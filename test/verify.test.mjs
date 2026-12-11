import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { access, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { VaultClient } from '../src/vault-client.mjs';

const execute = promisify(execFile);
const source = fileURLToPath(new URL('..', import.meta.url));
const verify = join(source, 'bin/verify.mjs');
const token = 'x'.repeat(48);
const sentinel = 'DO-NOT-LOG-THIS-PROXY-CONTENT';

test('Vault client classifies HTML access rejection versus service outage without logging bodies', async () => {
  for (const [status, code] of [[401, 'UNAUTHORIZED'], [403, 'UNAUTHORIZED'], [503, 'VAULT_ERROR'], [200, 'VAULT_RESPONSE']]) {
    const client = new VaultClient('https://vault.example.com', token, {
      fetch: async () => new Response(`<p>${sentinel}</p>`, { status }),
    });
    await assert.rejects(client.request('/v1/status'), (error) => error.code === code && !error.message.includes(sentinel));
  }
  const invalid = new VaultClient('https://vault.example.com', token, {
    fetch: async () => new Response('null', { status: 409 }),
  });
  await assert.rejects(invalid.request('/v1/status'), { code: 'VAULT_RESPONSE' });
});

test('terminal check separates Cloud from the trusted PC, refuses admin configuration and never writes state', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'codex-verify-home-'));
  t.after(() => rm(home, { force: true, recursive: true }));
  const env = { HOME: home, PATH: process.env.PATH, CODEX_VAULT_TOKEN: token };
  const run = (args, extra = {}) => execute(process.execPath, [verify, ...args], { env: { ...env, ...extra }, timeout: 5000 });
  await assert.rejects(run([]), (e) => e.code === 1 && JSON.parse(e.stdout).next_action === 'configure_connection');
  await assert.rejects(run(['--local']), (e) => e.code === 1 && JSON.parse(e.stdout).request_device_login === false);
  await assert.rejects(run(['--local'], { CODEX_DEVIN_EXECUTION: 'cloud' }), (e) => e.code === 1 && /This is a Cloud installation/.test(e.stdout));
  await assert.rejects(execute(process.execPath, [join(source, 'bin/onboard.mjs'), '--local'], {
    env: { ...env, CODEX_DEVIN_EXECUTION: 'cloud' }, timeout: 5000,
  }), (e) => e.code === 1 && /cannot create a local vault/.test(e.stderr));
  await assert.rejects(run(['--local', '--env', 'relative.env']), (e) => e.code === 1 && /absolute path/.test(e.stdout));
  await assert.rejects(access(join(home, '.local')), { code: 'ENOENT' });
  const admin = join(home, 'admin.env');
  await writeFile(admin, `CODEX_VAULT_TOKEN=${token}\nVAULT_ADMIN_TOKEN=${sentinel}\n`, { mode: 0o600 });
  await assert.rejects(run(['--local', '--env', admin]), (e) => e.code === 1 && /not the vault administrator configuration/.test(e.stdout)
    && !e.stdout.includes(sentinel) && !e.stdout.includes(token));
});

const integration = process.env.RUN_INTEGRATION_TESTS === '1' ? test : test.skip;
integration('npm verify: real loopback status with default path; no lease, no config writes, no login',
  { timeout: 15_000 }, async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'codex-verify-loopback-'));
    t.after(() => rm(home, { force: true, recursive: true }));
    const requests = [];
    const status = { configured: true, busy: false, recovery_required: false, revision: 9 };
    const server = createServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      assert.equal(request.headers.authorization, `Bearer ${token}`);
      response.end(JSON.stringify({ ...status, extra: sentinel }));
    });
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const dir = join(home, '.local/share/codex-on-devin/vault');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'worker.env'), `CODEX_VAULT_URL=http://127.0.0.1:${server.address().port}\nCODEX_VAULT_TOKEN=${token}\n`, { mode: 0o600 });
    const run = () => execute('npm', ['run', '--silent', 'verify', '--', '--local'], {
      cwd: source, env: { HOME: home, PATH: process.env.PATH }, timeout: 10000,
    });
    const result = JSON.parse((await run()).stdout);
    assert.equal(result.revision, 9);
    assert.equal(result.checked_via, 'terminal');
    assert.equal(result.next_action, 'reuse_existing_login');
    assert.equal(result.installation, 'local_worker');
    assert.equal(result.live_access_verified, false);
    assert.ok(!JSON.stringify(result).includes(sentinel));
    status.busy = true;
    await assert.rejects(run(), (e) => e.code === 2 && JSON.parse(e.stdout).next_action === 'wait');
    assert.deepEqual(requests, ['GET /v1/status', 'GET /v1/status']);
  });
