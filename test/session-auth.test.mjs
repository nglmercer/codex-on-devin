import test from 'node:test';
import assert from 'node:assert/strict';
import { access, chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { credentials } from '../support/testing.mjs';
import { lockSession, sessionHome, sessionStatus, SessionCredentials } from '../src/session-auth.mjs';

const exec = promisify(execFile);
const source = fileURLToPath(new URL('..', import.meta.url));
async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'codex-session-auth-test-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  return root;
}
async function seed(root) {
  await mkdir(sessionHome(root), { recursive: true, mode: 0o700 });
  const path = join(sessionHome(root), 'auth.json');
  await writeFile(path, JSON.stringify(credentials()), { mode: 0o600 });
  return path;
}

test('VM status is read-only, requires first login, and does not inherit known login from another VM', async (t) => {
  const root = await temporary(t);
  const missing = join(root, 'first');
  const empty = await sessionStatus(missing);
  assert.equal(empty.authorization_location, 'current_cloud_session');
  assert.equal(empty.request_device_login, true);
  assert.equal(empty.persists_across_vms, false);
  assert.equal(empty.device_login.verification_url, 'https://auth.openai.com/codex/device');
  assert.equal(empty.device_login.code_delivery, 'private_vm_terminal');
  assert.equal(Object.hasOwn(empty.device_login, 'user_code'), false);
  await assert.rejects(access(missing), { code: 'ENOENT' });
  await seed(missing);
  const ready = await sessionStatus(missing);
  assert.equal(ready.next_action, 'reuse_existing_login');
  assert.equal(ready.configured, true);
  assert.equal(ready.live_access_verified, false);
  assert.equal(ready.request_device_login, false);
  assert.equal(ready.device_login, undefined);
  assert.equal((await sessionStatus(join(root, 'second'))).next_action, 'authorize_once');
});

test('VM cache rejects symlinks and overly broad permissions without reading from them or asking to replace', async (t) => {
  const root = await temporary(t);
  const one = await seed(root);
  await chmod(one, 0o644);
  await assert.rejects(sessionStatus(root), { code: 'SESSION_AUTH_INVALID' });
  await rm(one);
  await symlink('/dev/null', one);
  await assert.rejects(sessionStatus(root), { code: 'SESSION_AUTH_INVALID' });
});

test('login and tasks share one VM-local lock without risking the PC vault', async (t) => {
  const root = await temporary(t);
  const unlock = await lockSession(root);
  try {
    assert.equal((await sessionStatus(root)).next_action, 'wait');
    assert.equal((await sessionStatus(root)).request_device_login, false);
    assert.equal((await sessionStatus(root)).device_login, undefined);
    await assert.rejects(lockSession(root), { code: 'SESSION_BUSY' });
  } finally { await unlock(); }
  const session = new SessionCredentials(root, () => assert.fail('No auth should be imported'));
  await assert.rejects(session.acquire(), { code: 'SESSION_LOGIN_REQUIRED' });
  assert.equal((await sessionStatus(root)).next_action, 'authorize_once');
});

const integration = process.env.RUN_INTEGRATION_TESTS === '1' ? test : test.skip;
integration('an interrupted device login releases its lock without authorizing or logging into a vault',
  { timeout: 10000 }, async (t) => {
    const root = await temporary(t);
    const zip = join(root, 'plugin.zip'), bundle = join(root, 'bundle');
    await exec('python3', ['bin/package.py', '--session-only', '--output', zip], { cwd: source });
    await exec('python3', ['-m', 'zipfile', '-e', zip, bundle]);
    const login = join(root, 'login.mjs'), home = join(root, 'plugin-home');
    await writeFile(login, `#!/usr/bin/env node
process.on('SIGTERM', () => process.exit(1));
console.log('LOGIN-PROCESS-READY');
setInterval(() => {}, 1000);
`, { mode: 0o700 });
    const command = `echo "LOGIN-WRAPPER-$$"; exec bash "${join(bundle, 'server/launch.sh')}" --device-login`;
    const wrapper = spawn('script', ['-q','-e','-c',command,'/dev/null'], {
      env: { HOME: root, PATH: process.env.PATH, SHELL: '/bin/bash', CODEX_BINARY: login, CODEX_PLUGIN_HOME: home },
      stdio: ['pipe','pipe','pipe'],
    });
    let wrapperPid;
    t.after(() => {
      if (wrapper.exitCode !== null || wrapper.signalCode !== null) return;
      if (wrapperPid) { try { process.kill(wrapperPid, 'SIGTERM'); } catch {} }
      wrapper.kill('SIGTERM');
    });
    const closed = new Promise((done) => wrapper.once('close', done));
    let started = false;
    const transcript = [];
    for await (const line of createInterface({ input: wrapper.stdout })) {
      transcript.push(line);
      if (line.startsWith('LOGIN-WRAPPER-')) wrapperPid = Number(line.slice('LOGIN-WRAPPER-'.length));
      if (line === 'LOGIN-PROCESS-READY') {
        assert.ok(Number.isSafeInteger(wrapperPid) && wrapperPid > 0);
        assert.equal((await sessionStatus(home)).next_action, 'wait');
        process.kill(wrapperPid, 'SIGINT');
        started = true;
      }
    }
    assert.equal(started, true, transcript.join('\n'));
    assert.equal(await closed, 1);
    assert.equal((await sessionStatus(home)).next_action, 'authorize_once');
  });
integration('session-only ZIP uses the real launcher and can run a fake Codex turn, without contacting a vault',
  { timeout: 15000 }, async (t) => {
    const root = await temporary(t);
    // Installed plugin path contains shell-sensitive characters on purpose.
    const zip = join(root, 'plugin.zip'), bundle = join(root, "owner's plugin"), home = join(root, "first VM's home");
    await exec('python3', ['bin/package.py','--session-only','--output',zip], { cwd: source });
    await exec('python3', ['-m','zipfile','-e',zip,bundle]);
    await mkdir(home, { mode: 0o700 });
    const fixture = join(bundle, 'support/fake-codex.mjs');
    await chmod(fixture, 0o700);
    const pluginHome = join(home, 'custom plugin home');
    const env = { HOME: home, PATH: process.env.PATH, SHELL: '/bin/bash', CODEX_BINARY: fixture, CODEX_PLUGIN_HOME: pluginHome,
      CODEX_VAULT_URL: 'http://127.0.0.1:1', CODEX_VAULT_TOKEN: 'not-a-vault-token' };
    const worker = spawn('bash', [join(bundle, 'server/launch.sh')], { cwd: home, env, stdio: ['pipe','pipe','pipe'] });
    worker.stderr.resume();
    const closed = new Promise((resolve) => worker.once('close', resolve));
    t.after(() => { if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL'); });
    const reader = createInterface({ input: worker.stdout })[Symbol.asyncIterator]();
    let id = 0;
    const call = async (method, params) => {
      worker.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
      const reply = JSON.parse((await reader.next()).value);
      assert.equal(reply.id, id);
      return reply.result;
    };
    const status = () => call('tools/call', { name: 'codex_auth_status' });
    const metadata = JSON.parse(await readFile(join(bundle, 'package.json'), 'utf8'));
    assert.equal((await call('initialize', { protocolVersion: '2025-06-18' })).serverInfo.version, metadata.version);
    const needsLogin = (await status()).structuredContent;
    assert.equal(needsLogin.auth_scope, 'session');
    assert.equal(needsLogin.request_device_login, true);
    assert.equal(needsLogin.device_login.verification_url, 'https://auth.openai.com/codex/device');
    assert.match(needsLogin.device_login.terminal_command, /--device-login$/);
    assert.ok(!JSON.stringify(needsLogin).includes('test-refresh-secret'));
    await assert.rejects(exec('bash', ['-c', needsLogin.device_login.terminal_command],
      { cwd: home, env }), (error) => error.code === 1 && /trusted private VM terminal/.test(error.stderr));
    await assert.rejects(access(pluginHome), { code: 'ENOENT' });
    await assert.rejects(exec('npm', ['run','--silent','verify'], { cwd: bundle, env }),
      (failure) => failure.code === 2 && JSON.parse(failure.stdout).authorization_location === 'current_cloud_session');
    const fakeLogin = join(root, 'fake-login.mjs');
    await writeFile(fakeLogin, `#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
if (!process.argv.includes('--device-auth') || !process.stdout.isTTY || process.env.OPENAI_API_KEY || process.env.CODEX_VAULT_TOKEN) process.exit(1);
console.log('FAKE-DEVICE-CODE');
await writeFile(join(process.env.CODEX_HOME, 'auth.json'), ${JSON.stringify(JSON.stringify(credentials()))}, { mode: 0o600 });
`, { mode: 0o700 });
    const interactive = await exec('script', ['-q', '-e', '-c',
      needsLogin.device_login.terminal_command, '/dev/null'],
      { cwd: home, env: { ...env, CODEX_PLUGIN_HOME: '', CODEX_BINARY: fakeLogin, OPENAI_API_KEY: 'must-not-be-inherited' } });
    assert.match(interactive.stdout, /reuse_existing_login/);
    assert.match(interactive.stdout, /FAKE-DEVICE-CODE/);
    assert.ok(!interactive.stdout.includes('test-refresh-secret'));
    const ready = (await status()).structuredContent;
    assert.equal(ready.next_action, 'reuse_existing_login');
    assert.equal(ready.device_login, undefined);
    assert.ok(!JSON.stringify(ready).includes('FAKE-DEVICE-CODE'));
    const loginResult = await exec(process.execPath, [join(bundle,'bin/session-login.mjs'),'--confirm-private-session'], { cwd: home, env });
    assert.equal(JSON.parse(loginResult.stdout).next_action, 'reuse_existing_login');
    const completed = await call('tools/call', { name: 'codex_start', arguments: {
      prompt:'fixture work', cwd: home, sandbox:'read-only', wait_seconds:3,
    } });
    const result = JSON.parse(completed.content[0].text);
    assert.equal(result.status, 'succeeded');
    assert.match(result.result, /\[redacted\]/);
    assert.ok(!result.result.includes('test-refresh-secret'));
    assert.equal((await status()).structuredContent.configured, true);
    worker.stdin.end();
    assert.equal(await closed, 0);
  });
