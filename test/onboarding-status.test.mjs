import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { access, mkdtemp, mkdir, rm, writeFile, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { JobManager } from '../src/jobs.mjs';
import { callTool } from '../src/protocol.mjs';
import { onboardingFailure, onboardingStatus } from '../src/onboarding-status.mjs';
import { SafeError } from '../src/files.mjs';

const exec = promisify(execFile);
const entry = fileURLToPath(new URL('../bin/onboard.mjs', import.meta.url));
const keys = { configured: false, revision: 0, busy: false, recovery_required: false };

test('onboarding action prioritizes recovery and a live lease over login', () => {
  const decisions = [
    [{}, 'authorize_once'],
    [{ configured: true, revision: 1 }, 'reuse_existing_login'],
    [{ configured: true, busy: true }, 'wait'],
    [{ busy: true }, 'wait'],
    [{ configured: true, busy: true, recovery_required: true }, 'operator_recovery'],
    [{ recovery_required: true }, 'operator_recovery'],
  ];
  for (const [fields, expected] of decisions) {
    const status = onboardingStatus({ ...keys, ...fields, credentials: 'not-for-output' });
    assert.equal(status.next_action, expected);
    assert.equal(status.ready, expected === 'reuse_existing_login');
    assert.equal(status.request_device_login, expected === 'authorize_once');
    assert.equal(status.authorization_location, expected === 'authorize_once' ? 'trusted_vault_host' : undefined);
    assert.equal(status.live_access_verified, false);
    assert.equal(Object.hasOwn(status, 'credentials'), false);
  }
  assert.equal(onboardingStatus(keys, { preparedCloud: true }).authorization_location, 'prepared_cloud_session');
  for (const invalid of [null, undefined, {}, { ...keys, revision: -1 }, { ...keys, revision: '0' }]) {
    assert.throws(() => onboardingStatus(invalid), { code: 'VAULT_RESPONSE' });
  }
});

test('every connection failure preserves its code and never requests device login', () => {
  const failures = [
    ['CONFIG', 'configure_connection'],
    ['VAULT_UNREACHABLE', 'check_vault_route'],
    ['IDENTITY_UNAVAILABLE', 'prepare_devin_oidc'],
    ['UNAUTHORIZED', 'verify_vault_access'],
    ['VAULT_RESPONSE', 'verify_vault_endpoint'],
    ['NOT_CONFIGURED', 'check_auth_status'],
    ['BUSY', 'wait'],
    ['RECOVERY_REQUIRED', 'operator_recovery'],
  ];
  for (const [code, action] of failures) {
    const actual = onboardingFailure(new SafeError(code, 'safe diagnostic'));
    assert.equal(actual.error, code);
    assert.equal(actual.next_action, action);
    assert.equal(actual.request_device_login, false);
    assert.equal(actual.ready, false);
    assert.equal(Object.hasOwn(actual, 'configured'), false);
  }
  const unexpected = onboardingFailure(new Error('secret-not-for-output'), { authCheck: true });
  assert.equal(unexpected.next_action, 'stop_and_report');
  assert.equal(unexpected.request_device_login, false);
  assert.ok(!JSON.stringify(unexpected).includes('secret-not-for-output'));
});

test('MCP auth status calls only /v1/status and emits an allowlisted decision', async () => {
  const requests = [];
  const manager = new JobManager({
    client: { request: async (path) => {
      requests.push(path);
      return { ...keys, configured: true, revision: 3, extra: 'test-secret' };
    } },
    spawnProcess() { throw new Error('auth status must not spawn Codex'); },
  });
  const reply = await callTool(manager, 'codex_auth_status');
  assert.deepEqual(requests, ['/v1/status']);
  const result = JSON.parse(reply.content[0].text);
  assert.equal(result.next_action, 'reuse_existing_login');
  assert.equal(result.revision, 3);
  assert.equal(result.live_access_verified, false);
  assert.equal(Object.hasOwn(result, 'extra'), false);
});

test('CLI preflight emits CONFIG and does not initialize a new vault', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'codex-preflight-home-'));
  t.after(() => rm(home, { force: true, recursive: true }));
  const env = { HOME: home, PATH: process.env.PATH };
  await assert.rejects(exec(process.execPath, [entry, '--check'], { env }), (error) => {
    assert.equal(error.code, 1);
    const response = JSON.parse(error.stdout);
    assert.equal(response.error, 'CONFIG');
    assert.equal(response.next_action, 'configure_connection');
    assert.equal(response.request_device_login, false);
    assert.equal(response.live_access_verified, false);
    return true;
  });
  await assert.rejects(exec(process.execPath, [entry, '--check', '--local'], { env }), { code: 1 });
  await assert.rejects(exec(process.execPath, [entry, '--check', '--dir', home], { env }), { code: 1 });
  await assert.rejects(access(join(home, '.local')), { code: 'ENOENT' });
});

test('a prepared Cloud bundle rejects local initialization and never falls back to a worker token', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'codex-preflight-cloud-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const src = fileURLToPath(new URL('..', import.meta.url));
  const home = join(root, 'home');
  await mkdir(home);
  for (const folder of ['src', 'bin', 'deploy']) await cp(join(src, folder), join(root, folder), { recursive: true });
  await writeFile(join(root, 'deploy/cloud.json'), '{"url":"https://vault.example.com","auth":"devin-oidc"}');
  const env = { HOME: home, PATH: root, CODEX_VAULT_URL: 'http://127.0.0.1:8787', CODEX_VAULT_TOKEN: 'a'.repeat(40) };
  const bundleEntry = join(root, 'bin/onboard.mjs');
  await assert.rejects(exec(process.execPath, [bundleEntry, '--local'], { env }), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /cannot create a local vault/);
    return true;
  });
  await assert.rejects(exec(process.execPath, [bundleEntry, '--check'], { env }), (error) => {
    assert.equal(error.code, 1);
    assert.equal(JSON.parse(error.stdout).error, 'IDENTITY_UNAVAILABLE');
    return true;
  });
});

const integration = process.env.RUN_INTEGRATION_TESTS === '1' ? test : test.skip;
integration('real CLI preflight exits 2 for an empty vault and 0 for an existing login (status requests only)', async (t) => {
  const { createServer } = await import('node:http');
  const responses = [keys, { ...keys, configured: true, revision: 7 }];
  const requests = [];
  const server = createServer((request, response) => {
    requests.push([request.method, request.url]);
    response.end(JSON.stringify({ ...responses.shift(), secret: 'never-printed' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const env = { PATH: process.env.PATH, CODEX_VAULT_URL: `http://127.0.0.1:${server.address().port}`, CODEX_VAULT_TOKEN: 'a'.repeat(40) };
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, '--check'], { env });
    let stdout = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.once('error', reject);
    child.once('close', (exit) => {
      try { resolve({ exit, response: JSON.parse(stdout) }); } catch (error) { reject(error); }
    });
  });
  const first = await run(), second = await run();
  assert.equal(first.exit, 2);
  assert.equal(first.response.next_action, 'authorize_once');
  assert.equal(second.exit, 0);
  assert.equal(second.response.next_action, 'reuse_existing_login');
  assert.equal(Object.hasOwn(second.response, 'secret'), false);
  assert.deepEqual(requests, [['GET', '/v1/status'], ['GET', '/v1/status']]);
});
