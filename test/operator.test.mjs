import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, stat, mkdir, chmod, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureVault, exportConnection, readPrivateEnv, configureDesktop, connectionStatus } from '../src/operator.mjs';
import { codexCommand, CODEX_VERSION } from '../src/codex-command.mjs';
import { token, credentials, setup } from '../support/testing.mjs';
import { prepareLocalVault } from '../src/local-onboarding.mjs';
import { SafeError } from '../src/files.mjs';

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'codex-config-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('one-time configuration never replaces keys or leaves a partial pair on a conflicting destination', async (t) => {
  const root = await temporary(t);
  await configureVault({ directory: root });
  const before = await readFile(join(root, 'vault.env'), 'utf8');
  await assert.rejects(configureVault({ directory: root }));
  assert.equal(await readFile(join(root, 'vault.env'), 'utf8'), before);
  const vault = await readPrivateEnv(join(root, 'vault.env'));
  const worker = await readPrivateEnv(join(root, 'worker.env'));
  assert.equal(vault.VAULT_TOKEN, worker.CODEX_VAULT_TOKEN);
  assert.notEqual(vault.VAULT_TOKEN, vault.VAULT_ADMIN_TOKEN);
  assert.equal((await stat(join(root, 'worker.env'))).mode & 0o777, 0o600);
  const conflicting = join(root, 'conflicting');
  await mkdir(conflicting);
  await writeFile(join(conflicting, 'worker.env'), 'keep-me', { mode: 0o600 });
  await assert.rejects(configureVault({ directory: conflicting }));
  await assert.rejects(readFile(join(conflicting, 'vault.env')), { code: 'ENOENT' });
  assert.equal(await readFile(join(conflicting, 'worker.env'), 'utf8'), 'keep-me');
});

test('Cloud connection export reuses the account token while excluding admin/key and preserving local configuration', async (t) => {
  const root = await temporary(t);
  await configureVault({ directory: root });
  const source = join(root, 'vault.env');
  const before = await readFile(source, 'utf8');
  const output = join(root, 'cloud.env');
  await exportConnection({ source, output, url: 'https://vault.example.com/' });
  const env = await readPrivateEnv(output);
  assert.deepEqual(Object.keys(env).sort(), ['CODEX_VAULT_TOKEN', 'CODEX_VAULT_URL']);
  assert.equal(env.CODEX_VAULT_TOKEN, (await readPrivateEnv(source)).VAULT_TOKEN);
  assert.equal(env.CODEX_VAULT_URL, 'https://vault.example.com');
  assert.equal(await readFile(source, 'utf8'), before);
  await assert.rejects(exportConnection({ source, output: source, url: 'https://vault.example.com' }));
  await assert.rejects(exportConnection({ source, output, url: 'https://other.example.com' }));
  await assert.rejects(exportConnection({ source, output: join(root, 'bad.env'), url: 'http://remote.example.com' }));
});

test('concurrent configuration cannot produce mismatched worker and vault tokens', async (t) => {
  const root = await temporary(t);
  const results = await Promise.allSettled([configureVault({ directory: root }), configureVault({ directory: root })]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal((await readPrivateEnv(join(root, 'worker.env'))).CODEX_VAULT_TOKEN,
    (await readPrivateEnv(join(root, 'vault.env'))).VAULT_TOKEN);
});

test('local bootstrap starts once, reuses configuration and never starts over another authority or clears a lease', async (t) => {
  const root = await temporary(t);
  let running = false;
  let starts = 0;
  const options = { directory: root, makeClient: () => ({ request: async (path) => {
    assert.equal(path, '/v1/status');
    if (!running) throw new SafeError('VAULT_UNREACHABLE', 'not started');
    return { configured: true, busy: true, recovery_required: true, revision: 8 };
  } }), launch: async () => { starts++; running = true; } };
  await prepareLocalVault(options);
  const before = await readFile(join(root, 'vault.env'), 'utf8');
  await prepareLocalVault(options);
  assert.equal(starts, 1);
  assert.equal(await readFile(join(root, 'vault.env'), 'utf8'), before);
  await assert.rejects(prepareLocalVault({ ...options, makeClient: () => ({ request: async () => {
    throw new SafeError('UNAUTHORIZED', 'another vault');
  } }) }), { code: 'UNAUTHORIZED' });
  await assert.rejects(prepareLocalVault({ ...options, expectedConnection: { CODEX_VAULT_URL: 'http://127.0.0.1:8787', CODEX_VAULT_TOKEN: 'wrong' } }));
  assert.equal(starts, 1);
  const missing = join(root, 'missing-vault');
  await assert.rejects(prepareLocalVault({ ...options, directory: missing, expectedConnection: { CODEX_VAULT_URL: 'http://127.0.0.1:8787', CODEX_VAULT_TOKEN: token } }));
  await assert.rejects(readFile(join(missing, 'vault.env')), { code: 'ENOENT' });
});

test('operator refuses readable-by-others env files and symlinks without including their contents in errors', async (t) => {
  const root = await temporary(t);
  const source = join(root, 'unsafe.env');
  await writeFile(source, 'PRIVATE_SENTINEL=do-not-print', { mode: 0o644 });
  await assert.rejects(readPrivateEnv(source), (error) => !error.message.includes('do-not-print'));
  await chmod(source, 0o600);
  const link = join(root, 'link.env');
  await symlink(source, link);
  await assert.rejects(readPrivateEnv(link));
});

test('Desktop configuration preserves other MCPs, contains no token and requires explicit replacement of a conflicting entry', async (t) => {
  const root = await temporary(t);
  await configureVault({ directory: root });
  await mkdir(join(root, '.devin'));
  const path = join(root, '.devin/mcp_config.local.json');
  const original = { other: 123, mcpServers: { existing: { command: 'preserve' }, 'codex-on-devin': { command: 'old' } } };
  await writeFile(path, JSON.stringify(original));
  const args = { project: root, workerEnv: join(root, 'worker.env'), server: new URL('../bin/worker.mjs', import.meta.url).pathname };
  await assert.rejects(configureDesktop({ ...args, workerEnv: join(root, 'vault.env'), replace: true }));
  await assert.rejects(configureDesktop(args));
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), original);
  await configureDesktop({ ...args, replace: true });
  const content = await readFile(path, 'utf8');
  const config = JSON.parse(content);
  assert.equal(config.other, 123);
  assert.deepEqual(config.mcpServers.existing, original.mcpServers.existing);
  assert.deepEqual(config.mcpServers['codex-on-devin'].args, [args.server, '--env', args.workerEnv]);
  assert.ok(!content.includes((await readPrivateEnv(args.workerEnv)).CODEX_VAULT_TOKEN));
  assert.ok(!content.includes('permissions'));
  await configureDesktop(args); // idempotent on the identical entry
});

test('diagnostics fetch only safe status and never acquire a lease or leak additional response properties', async (t) => {
  const ctx = await setup(t);
  const env = { CODEX_VAULT_URL: ctx.url, CODEX_VAULT_TOKEN: token };
  assert.equal((await connectionStatus({ env, client: ctx.client })).ready, false);
  await ctx.store.transact('import', { credentials: credentials() });
  const result = await connectionStatus({ env, client: ctx.client });
  assert.equal(result.ready, true);
  assert.equal(result.live_access_verified, false);
  assert.equal(ctx.store.status().busy, false);
  const extra = await connectionStatus({ env, client: { request: async (path) => {
    assert.equal(path, '/v1/status');
    return { ...ctx.store.status(), credentials: 'PRIVATE_SENTINEL' };
  } } });
  assert.ok(!JSON.stringify(extra).includes('PRIVATE_SENTINEL'));
  const lease = await ctx.client.request('/v1/lease', {});
  assert.equal((await connectionStatus({ env, client: ctx.client })).ready, false);
  await ctx.client.request('/v1/release', lease);
});

test('worker chooses only the dedicated matching CLI, with an explicit override and pinned npx fallback', async (t) => {
  const root = await temporary(t);
  assert.deepEqual(codexCommand({ HOME: root }), { command: 'npx', prefix: ['-y', `@openai/codex@${CODEX_VERSION}`] });
  const prefix = join(root, '.local/share/codex-on-devin', `cli-${CODEX_VERSION}`);
  await mkdir(join(prefix, 'bin'), { recursive: true });
  await mkdir(join(prefix, 'lib/node_modules/@openai/codex'), { recursive: true });
  await writeFile(join(prefix, 'bin/codex'), 'test-double');
  const pkg = join(prefix, 'lib/node_modules/@openai/codex/package.json');
  await writeFile(pkg, JSON.stringify({ version: CODEX_VERSION }));
  assert.deepEqual(codexCommand({ HOME: root }), { command: join(prefix, 'bin/codex'), prefix: [] });
  assert.deepEqual(codexCommand({ HOME: root, CODEX_BINARY: '/explicit/codex' }), { command: '/explicit/codex', prefix: [] });
  await writeFile(pkg, JSON.stringify({ version: '0.0.0' }));
  assert.equal(codexCommand({ HOME: root }).command, 'npx');
});
