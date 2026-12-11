import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setup, credentials, fixture, token, until } from '../support/testing.mjs';
import { VaultClient } from '../src/vault-client.mjs';
import { JobManager } from '../src/jobs.mjs';

// Opt in on a normal Linux host or CI. This suite opens TCP listeners and real
// child-process pipes, which some managed execution sandboxes prohibit.
const integration = process.env.RUN_INTEGRATION_TESTS === '1' ? test : test.skip;
integration('real HTTP + child CLI: refresh reuse, resume, cancellation and group termination', async (t) => {
  const ctx = await setup(t);
  await ctx.store.transact('import', { credentials: credentials() });
  await new Promise((done, reject) => { ctx.server.once('error', reject); ctx.server.listen(0, '127.0.0.1', done); });
  const client = new VaultClient(`http://127.0.0.1:${ctx.server.address().port}`, token);
  const manager = new JobManager({ command: { command: process.execPath, prefix: [fixture] }, home: join(ctx.root, 'real-worker'), client });
  try {
    const first = await manager.start({ cwd: ctx.root, prompt: 'first' });
    assert.equal((await manager.wait(first, 5)).status, 'succeeded');
    const second = await manager.start({ prompt: 'continue' }, first);
    assert.equal((await manager.wait(second, 5)).status, 'succeeded');
    const hang = await manager.start({ cwd: ctx.root, prompt: 'wait', model: 'hang' });
    await until(() => hang.message.includes('child_pid='));
    const pid = Number(/child_pid=(\d+)/.exec(hang.message)[1]);
    manager.stop(hang);
    assert.equal((await manager.wait(hang, 5)).status, 'cancelled');
    await until(async () => {
      try { return (await readFile(`/proc/${pid}/stat`, 'utf8')).split(') ')[1].startsWith('Z'); }
      catch { return true; }
    });
    assert.equal((await client.request('/v1/status')).busy, false);
  } finally {
    await manager.close();
    ctx.server.closeAllConnections();
    await new Promise((done) => ctx.server.close(done));
  }
});

integration('real stdio MCP completes a task and shuts down with no leaked account lease', async (t) => {
  const ctx = await setup(t);
  await ctx.store.transact('import', { credentials: credentials() });
  await new Promise((done, reject) => { ctx.server.once('error', reject); ctx.server.listen(0, '127.0.0.1', done); });
  await chmod(fixture, 0o755);
  const child = spawn(process.execPath, [new URL('../server/server.mjs', import.meta.url).pathname], {
    env: { ...process.env, CODEX_VAULT_URL: `http://127.0.0.1:${ctx.server.address().port}`, CODEX_VAULT_TOKEN: token,
      CODEX_BINARY: fixture, CODEX_PLUGIN_HOME: join(ctx.root, 'stdio-worker') },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let sequence = 0;
  const calls = new Map();
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const message = JSON.parse(buffer.slice(0, index)); buffer = buffer.slice(index + 1);
      calls.get(message.id)?.(message); calls.delete(message.id);
    }
  });
  child.stderr.resume();
  const call = (method, params) => new Promise((done, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => reject(new Error('MCP response timed out')), 10_000);
    calls.set(id, (value) => { clearTimeout(timer); done(value); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  try {
    const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(init.result.serverInfo.name, 'codex-on-devin');
    assert.match(init.result.instructions, /codex_auth_status/);
    assert.match(init.result.instructions, /request_device_login/);
    const status = await call('tools/call', { name: 'codex_auth_status', arguments: {} });
    assert.equal(status.result.structuredContent.next_action, 'reuse_existing_login');
    assert.equal(status.result.structuredContent.request_device_login, false);
    assert.deepEqual(JSON.parse(status.result.content[0].text), status.result.structuredContent);
    assert.equal((await call('tools/list')).result.tools.length, 5);
    const response = await call('tools/call', { name: 'codex_start', arguments: { cwd: ctx.root, prompt: 'task', wait_seconds: 5 } });
    assert.equal(response.result.isError, false);
    assert.equal(JSON.parse(response.result.content[0].text).status, 'succeeded');
  } finally {
    const closed = new Promise((done) => child.once('close', done));
    child.stdin.end();
    await closed;
    ctx.server.closeAllConnections();
    await new Promise((done) => ctx.server.close(done));
  }
  assert.equal((await ctx.client.request('/v1/status')).busy, false);
});

integration('MCP loaded without a Cloud connection tells the agent what to do, not to log in', async () => {
  const execute = promisify(execFile);
  for (const protocolVersion of ['2025-06-18', '2024-11-05']) {
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'codex_auth_status', arguments: {} } },
    ];
    const launcher = new URL('../server/launch.sh', import.meta.url).pathname;
    // Do not inherit the host's real vault configuration or tokens.
    const script = 'printf "%s\\n" "$1" | "$2" "$3"';
    const input = requests.map((request) => JSON.stringify(request)).join('\n');
    const { stdout } = await execute('bash', ['-c', script, 'test', input, 'bash', launcher], {
      env: { HOME: '/var/empty', PATH: process.env.PATH }, timeout: 5000,
    });
    const [init, status] = stdout.trim().split('\n').map(JSON.parse);
    assert.equal(init.result.protocolVersion, protocolVersion);
    assert.match(init.result.instructions, /Never create a VM-local vault/);
    assert.equal(status.result.isError, true);
    const payload = JSON.parse(status.result.content[0].text);
    assert.equal(payload.error, 'CONFIG');
    assert.equal(payload.next_action, 'configure_connection');
    assert.match(payload.guidance, /private HTTPS origin/);
    assert.equal(payload.request_device_login, false);
    if (protocolVersion === '2025-06-18') assert.deepEqual(status.result.structuredContent, payload);
    else assert.equal(status.result.structuredContent, undefined);
  }
});
