import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setup, credentials, fixture, until, delay } from '../support/testing.mjs';
import { JobManager } from '../src/jobs.mjs';
import { callTool } from '../src/protocol.mjs';
import { workerRuntime } from '../support/worker-process.mjs';

const command = { command: process.execPath, prefix: [fixture] };
async function worker(t, env = {}, options = {}) {
  const context = await setup(t);
  await context.store.transact('import', { credentials: credentials() });
  const runtime = workerRuntime();
  const manager = new JobManager({
    command, home: join(context.root, 'worker'), client: context.client,
    env: { ...process.env, ...env }, ...runtime, ...options,
  });
  // Node test after hooks run in registration order; stop children first.
  return { ...context, manager, runtime };
}

test('two different session machines reuse one login including refreshed tokens, without leaking vault secrets', async (t) => {
  const ctx = await worker(t, {
    CODEX_VAULT_TOKEN: 'worker-secret-not-for-child', VAULT_ADMIN_TOKEN: 'admin-secret-not-for-child',
    OPENAI_API_KEY: 'api-secret', CODEX_ACCESS_TOKEN: 'access-secret', OPENAI_BASE_URL: 'https://wrong-provider.example',
  });
  const capture = join(ctx.root, 'capture.json');
  ctx.manager.env.TEST_CAPTURE = capture;
  const job = await ctx.manager.start({ cwd: ctx.root, prompt: 'Do the task $(not-a-shell)', sandbox: 'read-only' });
  const result = await ctx.manager.wait(job, 5);
  assert.equal(result.status, 'succeeded');
  assert.ok(!result.result.includes('test-refresh-secret'));
  assert.ok(result.result.includes('[redacted]'));
  const actual = JSON.parse(await readFile(capture, 'utf8'));
  assert.equal(actual.prompt, 'Do the task $(not-a-shell)');
  for (const field of ['vaultToken', 'adminToken', 'apiKey', 'accessToken', 'provider']) assert.equal(actual[field], undefined);
  assert.equal(actual.args[actual.args.indexOf('-s') + 1], 'read-only');
  await assert.rejects(readFile(join(ctx.root, 'worker/codex/auth.json')), { code: 'ENOENT' });
  await ctx.manager.close();
  const next = new JobManager({ command, home: join(ctx.root, 'different-machine'), client: ctx.client, env: { ...process.env, TEST_CAPTURE: capture }, ...ctx.runtime });
  const second = await next.start({ cwd: ctx.root, prompt: 'Another task' });
  assert.equal((await next.wait(second, 5)).status, 'succeeded');
  assert.equal(JSON.parse(await readFile(capture, 'utf8')).auth.tokens.refresh_token, 'test-refresh-secret-rotated');
  await next.close();
  assert.equal((await ctx.client.request('/v1/status')).busy, false);
});

test('resume uses saved thread, cwd and sandbox after MCP process restart', async (t) => {
  const { root, manager, client, runtime } = await worker(t);
  const first = await manager.start({ cwd: root, prompt: 'first', sandbox: 'read-only' });
  await manager.wait(first, 5);
  await manager.close();
  const capture = join(root, 'resume.json');
  const next = new JobManager({ command, home: join(root, 'worker'), client, env: { ...process.env, TEST_CAPTURE: capture }, ...runtime });
  const original = await next.get(first.id);
  const resumed = await next.start({ prompt: 'continue' }, original);
  assert.equal((await next.wait(resumed, 5)).status, 'succeeded');
  const actual = JSON.parse(await readFile(capture, 'utf8'));
  assert.ok(actual.args.includes('resume'));
  assert.ok(actual.args.includes(first.threadId));
  assert.equal(actual.args[actual.args.indexOf('-s') + 1], 'read-only');
  await next.close();
});

test('cancel signals the process group and releases the account; concurrent start is refused', async (t) => {
  const { root, manager, client, runtime } = await worker(t);
  try {
    const job = await manager.start({ cwd: root, prompt: 'wait', model: 'hang' });
    await until(() => job.message.includes('child_pid='));
    await assert.rejects(manager.start({ cwd: root, prompt: 'race' }), { code: 'BUSY' });
    await assert.rejects(client.request('/v1/lease', {}), { code: 'BUSY' });
    const pid = Number(/child_pid=(\d+)/.exec(job.message)[1]);
    manager.stop(job);
    assert.equal((await manager.wait(job, 5)).status, 'cancelled');
    assert.deepEqual(runtime.signals[0], { pid: -pid, signal: 'SIGTERM' });
    assert.equal((await client.request('/v1/status')).busy, false);
  } finally { await manager.close(); }
});

test('heartbeat failure stops a job and keeps a disconnected account quarantined', async (t) => {
  const { root, manager, client } = await worker(t, {}, { heartbeatMs: 30, killMs: 50 });
  const original = client.request.bind(client);
  try {
    const job = await manager.start({ cwd: root, prompt: 'wait', model: 'hang' });
    client.request = async (path, ...rest) => {
      if (path === '/v1/heartbeat' || path === '/v1/release') throw new Error('simulated disconnect');
      return original(path, ...rest);
    };
    const result = await manager.wait(job, 5);
    assert.equal(result.status, 'failed');
    assert.equal(result.error.code, 'AUTH_SYNC');
    assert.equal((await original('/v1/status')).busy, true);
  } finally { client.request = original; await manager.close(); }
});

test('spawn failures and incomplete turns cannot report success', async (t) => {
  const { root, manager } = await worker(t);
  try {
    manager.command = { command: join(root, 'missing-codex'), prefix: [] };
    const missing = await manager.start({ cwd: root, prompt: 'task' });
    assert.equal((await manager.wait(missing, 5)).error.code, 'SPAWN');
    manager.command = command;
    const incomplete = await manager.start({ cwd: root, prompt: 'task', model: 'truncated' });
    assert.equal((await manager.wait(incomplete, 5)).status, 'failed');
    const failure = await manager.start({ cwd: root, prompt: 'task', model: 'failure' });
    const result = await manager.wait(failure, 5);
    assert.equal(result.status, 'failed');
    assert.match(result.error.message, /quota_exceeded/);
    assert.ok(!JSON.stringify(result).includes('test-refresh-secret'));
  } finally { await manager.close(); }
});

test('tool validation refuses unknown flags and unbounded waits; workspace restriction rejects traversal', async (t) => {
  const { root, manager } = await worker(t);
  for (const args of [{}, { cwd: '/tmp', prompt: 'x', wait_seconds: 999 }, { cwd: '/tmp', prompt: 'x', sandbox: 'danger-full-access' }, { cwd: '/tmp', prompt: 'x', arbitrary_flag: '--oss' }, { cwd: '/tmp', prompt: 'x', toString: 'unexpected field' }]) {
    await assert.rejects(callTool(manager, 'codex_start', args), { code: 'INPUT' });
  }
  const allowed = join(root, 'project');
  await mkdir(allowed);
  manager.env.CODEX_WORKSPACE_ROOT = allowed;
  await assert.rejects(manager.start({ cwd: root, prompt: 'task' }), { code: 'CWD' });
  await manager.close();
});

test('timeout and server shutdown stop work and save the account', async (t) => {
  const { root, manager, client } = await worker(t, {}, { killMs: 20 });
  const job = await manager.start({ cwd: root, prompt: 'wait', model: 'hang', timeout_seconds: 0.05 });
  assert.equal((await manager.wait(job, 5)).error.code, 'TIMEOUT');
  const next = await manager.start({ cwd: root, prompt: 'wait', model: 'hang' });
  await delay(30);
  await manager.close();
  assert.equal(next.status, 'cancelled');
  assert.equal((await client.request('/v1/status')).busy, false);
});

test('shutdown waits for an in-flight credential acquisition and then stops that job', async (t) => {
  const { root, manager, client } = await worker(t);
  const original = client.request.bind(client);
  let acquired = false;
  let unblock;
  const gate = new Promise((done) => { unblock = done; });
  client.request = async (path, ...rest) => {
    if (path === '/v1/lease') { acquired = true; await gate; }
    return original(path, ...rest);
  };
  const starting = manager.start({ cwd: root, prompt: 'wait', model: 'hang' });
  await until(() => acquired);
  const closing = manager.close();
  unblock();
  const job = await starting;
  await closing;
  assert.ok(['cancelled', 'succeeded'].includes(job.status));
  assert.equal((await original('/v1/status')).busy, false);
  await assert.rejects(manager.start({ cwd: root, prompt: 'late task' }), { code: 'SHUTTING_DOWN' });
});
