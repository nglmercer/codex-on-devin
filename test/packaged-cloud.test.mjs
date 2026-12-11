import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as httpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { identityVerifier } from '../src/devin-identity.mjs';
import { createVaultServer } from '../src/vault-http.mjs';
import { VaultStore } from '../src/vault-store.mjs';
import { credentials, until } from '../support/testing.mjs';

const execute = promisify(execFile);
const source = fileURLToPath(new URL('../', import.meta.url));
const flag = process.env.RUN_INTEGRATION_TESTS === '1';
const integration = flag ? test : test.skip;
const loopback = '127.0.0.1';
const sentinel = 'test-refresh-secret';
const orgId = 'fixture-org';
const userId = 'fixture-user';
const path = [dirname(process.execPath), '/usr/bin', '/bin'].join(':');
const protocolVersion = '2025-06-18';

function signFixture(key, claims) {
  const now = Math.floor(Date.now() / 1000);
  const content = [
    { alg: 'RS256', kid: 'fixture' },
    { iat: now - 1, exp: now + 300, org_id: orgId, requesting_user_id: userId, ...claims },
  ].map((item) => Buffer.from(JSON.stringify(item)).toString('base64url')).join('.');
  return `${content}.${sign('sha256', Buffer.from(content), key).toString('base64url')}`;
}

function spawnMcp(manifest, root, env) {
  const server = manifest.mcpServers['codex-on-devin'];
  const child = spawn(server.command, server.args.map((arg) => arg.replace('${CLAUDE_PLUGIN_ROOT}', root)), {
    cwd: root, env: { ...env, ...server.env }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let sequence = 0;
  let stopped;
  const waiters = new Map();
  const finish = (error) => {
    stopped ??= error;
    for (const { reject } of waiters.values()) reject(stopped);
    waiters.clear();
  };
  child.stdin.on('error', finish);
  child.on('error', finish);
  child.stderr.resume(); // Never include possibly sensitive worker output in an error.
  const closed = new Promise((done) => child.once('close', (code) => {
    finish(new Error('Packaged MCP closed before replying'));
    done(code);
  }));
  createInterface({ input: child.stdout }).on('line', (line) => {
    let reply;
    try { reply = JSON.parse(line); }
    catch { finish(new Error('Packaged launcher emitted non-MCP STDOUT')); return; }
    const waiter = waiters.get(reply.id);
    if (!waiter) return;
    waiters.delete(reply.id);
    if (reply.error) waiter.reject(new Error(`Packaged MCP protocol error: ${reply.error.code}`));
    else waiter.resolve(reply.result);
  });
  function call(method, params) {
    if (stopped) return Promise.reject(stopped);
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(id);
        reject(new Error(`Packaged MCP did not answer ${method}`));
      }, 20_000);
      waiters.set(id, {
        resolve: (result) => { clearTimeout(timer); resolve(result); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  return {
    call,
    tool: async (name, args = {}) => {
      const reply = await call('tools/call', { name, arguments: args });
      assert.equal(reply.content.length, 1);
      const result = JSON.parse(reply.content[0].text);
      assert.ok(!JSON.stringify(reply).includes(sentinel), 'Dummy credentials appeared in MCP output');
      return { isError: reply.isError, result };
    },
    async close() {
      child.stdin.end();
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      try { return await closed; }
      finally { clearTimeout(timer); }
    },
  };
}

integration('Cloud ZIP: independent Linux launcher workers share a dummy vault over real HTTPS and reject other OIDC identities',
  { timeout: 60_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'codex-cloud-stage-'));
    const workers = [];
    let service;
    let store;
    try {
      const env = { HOME: root, PATH: path };
      const cert = join(root, 'certificate.pem');
      const tlsKey = join(root, 'certificate-key.pem');
      await execute('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
        '-subj', '/CN=codex-cloud-stage', '-addext', `subjectAltName=IP:${loopback}`,
        '-keyout', tlsKey, '-out', cert], { env });
      const oidc = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const keys = [{ ...oidc.publicKey.export({ format: 'jwk' }), alg: 'RS256', use: 'sig', kid: 'fixture' }];
      const storeOptions = { directory: join(root, 'vault'), key: randomBytes(32).toString('hex') };
      store = await VaultStore.open(storeOptions);
      let vaultHandler;
      let jwksRequests = 0;
      service = httpsServer({ key: await readFile(tlsKey), cert: await readFile(cert) }, (req, res) => {
        if (req.method === 'GET' && req.url === '/.well-known/jwks.json') {
          jwksRequests++;
          res.setHeader('Content-Type', 'application/json').end(JSON.stringify({ keys }));
        } else {
          void vaultHandler(req, res);
        }
      });
      await new Promise((done, reject) => {
        service.once('error', reject);
        service.listen(0, loopback, done);
      });
      const origin = `https://${loopback}:${service.address().port}`;
      const ca = await readFile(cert);
      // Explicitly trust only the generated test certificate (TLS verification stays on).
      const verifyIdentity = identityVerifier({ issuer: origin, audience: origin, orgId, userId,
        fetch: async (url, options) => {
          assert.equal(url, `${origin}/.well-known/jwks.json`);
          const { get } = await import('node:https');
          return new Promise((resolve, reject) => {
            get(url, { ca, signal: options.signal }, async (response) => {
              try {
                const body = [];
                for await (const chunk of response) body.push(chunk);
                resolve(new Response(Buffer.concat(body), { status: response.statusCode }));
              } catch (error) { reject(error); }
            }).on('error', reject);
          });
        } });
      const vaultOptions = {
        token: randomBytes(32).toString('hex'), adminToken: randomBytes(32).toString('hex'), verifyIdentity,
      };
      const wireVault = () => { [vaultHandler] = createVaultServer(store, vaultOptions).listeners('request'); };
      wireVault();

      const zip = join(root, 'cloud.zip');
      await execute('python3', [join(source, 'bin/package.py'), '--cloud-url', origin, '--output', zip], { env });
      const base = join(root, 'fixture-bin');
      await mkdir(base);
      await writeFile(join(base, 'devin-oidc'), `#!/bin/sh
set -eu
[ "$#" = 5 ] && [ "$1" = token ] && [ "$2" = --audience ] &&
[ "$3" = "${origin}" ] && [ "$4" = --subject-keys ] && [ "$5" = 'org_id requesting_user_id' ]
exec cat "$HOME/dummy-oidc.jwt"
`, { mode: 0o700 });

      async function freshWorker(id, claims = {}) {
        const home = join(root, id);
        await mkdir(home, { mode: 0o700 });
        assert.deepEqual(store.status().recovery_required, false);
        const bundle = join(home, 'plugin');
        await execute('python3', ['-m', 'zipfile', '-e', zip, bundle], { env });
        await writeFile(join(home, 'dummy-oidc.jwt'), signFixture(oidc.privateKey, { iss: origin, aud: origin, devin_id: id, ...claims }), { mode: 0o600 });
        const manifest = JSON.parse(await readFile(join(bundle, '.devin-plugin/plugin.json'), 'utf8'));
        assert.equal(manifest.mcpServers['codex-on-devin'].env.CODEX_VAULT_AUTH, 'devin-oidc');
        assert.equal(manifest.mcpServers['codex-on-devin'].env.CODEX_VAULT_TOKEN, undefined);
        const fake = join(bundle, 'support/fake-codex.mjs');
        await chmod(fake, 0o700);
        const data = join(home, 'worker');
        const capture = join(home, 'dummy-capture.json');
        assert.equal(await access(data).then(() => true, () => false), false);
        const mcp = spawnMcp(manifest, bundle, {
          HOME: home, PATH: `${base}:${path}`, NODE_EXTRA_CA_CERTS: cert,
          CODEX_BINARY: fake, CODEX_PLUGIN_HOME: data, TEST_CAPTURE: capture,
        });
        workers.push(mcp);
        assert.equal((await mcp.call('initialize', { protocolVersion })).protocolVersion, protocolVersion);
        await mcp.call('tools/list');
        return { mcp, bundle, capture, data, home, fake };
      }

      const first = await freshWorker('fixture-worker-a');
      const check = (worker) => worker.mcp.tool('codex_auth_status');
      const empty = await check(first);
      assert.equal(empty.isError, false);
      assert.equal(empty.result.next_action, 'authorize_once');
      assert.equal(empty.result.authorization_location, 'prepared_cloud_session');
      assert.equal(empty.result.request_device_login, true);
      assert.equal(await access(first.data).then(() => true, () => false), false, 'Status must not create account state');

      const fakeLogin = join(base, 'fixture-device-login');
      const calls = join(root, 'fake-login-calls');
      // Exercise the production onboarding and the live vault PUT with dummy
      // state. The test binary never opens a login page or calls a provider.
      await writeFile(fakeLogin, `#!/usr/bin/env node
import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
if (!process.stdout.isTTY || !process.argv.includes('--device-auth') || process.env.OPENAI_API_KEY) process.exit(2);
await appendFile(process.env.FIXTURE_LOGIN_CALLS, 'device-login\\n');
await writeFile(join(process.env.CODEX_HOME, 'auth.json'), ${JSON.stringify(JSON.stringify(credentials()))}, { mode: 0o600 });
`, { mode: 0o700 });
      const onboard = (worker, useTerminal) => {
        const cmd = join(worker.bundle, 'bin/onboard.mjs');
        const options = {
          cwd: worker.bundle,
          env: { HOME: worker.home, PATH: `${base}:${path}`, NODE_EXTRA_CA_CERTS: cert,
            CODEX_BINARY: fakeLogin, FIXTURE_LOGIN_CALLS: calls, OPENAI_API_KEY: 'forbidden' },
        };
        return useTerminal ? execute('script', ['-q', '-e', '-c', `node "${cmd}" --confirm-private-session`, '/dev/null'], options)
          : execute(process.execPath, [cmd, '--confirm-private-session'], options);
      };
      await assert.rejects(onboard(first, false), (error) => error.code === 1 && /trusted private VM terminal/.test(error.stderr));
      assert.equal((await check(first)).result.configured, false);
      const saved = await onboard(first, true);
      assert.match(saved.stdout, /account saved/);
      assert.ok(!saved.stdout.includes(sentinel));
      const second = await freshWorker('fixture-worker-b');
      const wrong = await freshWorker('fixture-other-user', { requesting_user_id: 'fixture-unauthorized' });
      const rejected = await check(wrong);
      assert.equal(rejected.isError, true);
      assert.equal(rejected.result.error, 'UNAUTHORIZED');
      assert.equal(rejected.result.request_device_login, false);

      const ready = await check(first);
      assert.equal(ready.result.next_action, 'reuse_existing_login');
      assert.equal(ready.result.live_access_verified, false);
      const work = (worker, extra = {}) => worker.mcp.tool('codex_start', {
        cwd: worker.bundle, prompt: 'Staging fixture only', sandbox: 'read-only',
        timeout_seconds: 15, ...extra,
      });
      const ongoing = await work(first, { model: 'hang' });
      assert.equal(ongoing.isError, false);
      assert.equal(ongoing.result.status, 'running');
      assert.equal((await check(second)).result.next_action, 'wait');
      assert.equal((await work(second)).result.error, 'BUSY');
      await until(async () => {
        const status = await first.mcp.tool('codex_get', { job_id: ongoing.result.job_id });
        return status.result.result.includes('child_pid=');
      });
      const cancelled = await first.mcp.tool('codex_cancel', { job_id: ongoing.result.job_id });
      assert.equal(cancelled.result.status, 'cancelled');
      assert.equal(store.status().busy, false);
      const complete = await work(first, { wait_seconds: 5 });
      assert.equal(complete.result.status, 'succeeded');
      assert.equal((await check(second)).result.revision, 2);
      assert.equal((await check(second)).result.request_device_login, false);
      // No previous conversation, worker directory, or in-memory vault state.
      await first.mcp.close();
      workers.splice(workers.indexOf(first.mcp), 1);
      await store.close();
      store = await VaultStore.open(storeOptions);
      wireVault();
      const fresh = await freshWorker('fixture-worker-fresh');
      const reused = await check(fresh);
      assert.equal(reused.result.auth_scope, 'personal_cloud_vault');
      assert.equal(reused.result.login_reuse, 'eligible_vms_same_vault');
      assert.equal(reused.result.next_action, 'reuse_existing_login');
      assert.equal(reused.result.request_device_login, false);
      assert.equal(reused.result.revision, 2);
      const noLogin = await onboard(fresh, false);
      assert.match(noLogin.stdout, /no login needed/);
      assert.equal(await readFile(calls, 'utf8'), 'device-login\n');
      assert.equal((await work(fresh, { wait_seconds: 5 })).result.status, 'succeeded');
      const captured = JSON.parse(await readFile(fresh.capture, 'utf8'));
      assert.ok(captured.auth.tokens.refresh_token === `${sentinel}-rotated`, 'Second independent worker did not load the rotated dummy state');
      assert.equal(store.status().revision, 3);
      assert.equal(store.status().busy, false);
      assert.equal(jwksRequests, 1);
    } finally {
      await Promise.all(workers.map((worker) => worker.close()));
      if (service?.listening) {
        await new Promise((done) => { service.close(done); service.closeAllConnections(); });
      }
      await store?.close();
      await rm(root, { recursive: true, force: true });
    }
  });
