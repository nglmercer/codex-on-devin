import { constants } from 'node:fs';
import { open, mkdir, lstat, rm, realpath, readFile } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { parseEnv } from 'node:util';
import { atomicWrite, SafeError } from './files.mjs';
import { vaultUrl } from './vault-client.mjs';
import { workerClient } from './connection.mjs';
import { connectionEnvironment } from './deployment.mjs';

const fail = (message) => new SafeError('CONFIG', message);
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);

// Read only the explicitly selected file. Never source dotenv in a shell or
// inherit its admin secrets into another process.
export async function readPrivateEnv(path) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const info = await file.stat();
    if (!info.isFile() || info.size > 32 * 1024 || (info.mode & 0o077)
      || (process.getuid && info.uid !== process.getuid())) throw new Error();
    return parseEnv(await file.readFile('utf8'));
  } catch { throw fail('Cannot read the selected env file. Use an owned regular file with permissions 600.'); }
  finally { await file?.close(); }
}

async function parent(path) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const info = await lstat(dirname(path));
  if (!info.isDirectory() || info.isSymbolicLink()) throw fail('Expected a configuration directory, not a symlink');
}

async function exclusiveFiles(entries) {
  const created = [];
  try {
    for (const [path, content] of entries) {
      await parent(path);
      const file = await open(path, 'wx', 0o600);
      created.push(path);
      try { await file.writeFile(content); await file.sync(); }
      finally { await file.close(); }
    }
  } catch {
    await Promise.all(created.map((path) => rm(path, { force: true })));
    throw fail('Configuration was not written. Existing files are never overwritten; select a new destination.');
  }
}

function workerValues(env, url) {
  const token = env.CODEX_VAULT_TOKEN ?? env.VAULT_TOKEN;
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(token ?? '')) throw fail('The selected file has no valid worker token');
  return { url: vaultUrl(url ?? env.CODEX_VAULT_URL), token };
}

export async function configureVault({ directory, url = 'http://127.0.0.1:8787' }) {
  directory = resolve(directory);
  url = vaultUrl(url);
  const token = randomBytes(32).toString('hex');
  await parent(join(directory, 'vault.env'));
  const lockPath = join(directory, 'configure.lock');
  let lock;
  try { lock = await open(lockPath, 'wx', 0o600); }
  catch { throw fail('Configuration is already running or was interrupted. Check configure.lock before retrying.'); }
  try { await exclusiveFiles([
    [join(directory, 'vault.env'), [
      `VAULT_ENCRYPTION_KEY=${randomBytes(32).toString('hex')}`,
      `VAULT_TOKEN=${token}`, `VAULT_ADMIN_TOKEN=${randomBytes(32).toString('hex')}`,
      `CODEX_VAULT_URL=${url}`, 'VAULT_DATA_DIR=./data', 'VAULT_HOST=127.0.0.1', 'PORT=8787', '',
    ].join('\n')],
    [join(directory, 'worker.env'), `CODEX_VAULT_URL=${url}\nCODEX_VAULT_TOKEN=${token}\n`],
  ]); } finally { await lock.close(); await rm(lockPath, { force: true }); }
}

export async function exportConnection({ source, output, url }) {
  source = resolve(source);
  output = resolve(output);
  if (source === output) throw fail('Choose a new connection file; the source configuration is preserved');
  const values = workerValues(await readPrivateEnv(source), url);
  await exclusiveFiles([[output, `CODEX_VAULT_URL=${values.url}\nCODEX_VAULT_TOKEN=${values.token}\n`]]);
  return { transport: values.url.startsWith('https:') ? 'https' : 'loopback', saved: true };
}

export async function connectionStatus({ env, client }) {
  env = connectionEnvironment(env);
  const url = vaultUrl(env.CODEX_VAULT_URL);
  client ??= workerClient(env);
  const status = await client.request('/v1/status');
  if (typeof status.configured !== 'boolean' || typeof status.busy !== 'boolean'
    || typeof status.recovery_required !== 'boolean' || !Number.isSafeInteger(status.revision) || status.revision < 0) {
    throw new SafeError('VAULT_RESPONSE', 'Invalid vault status response');
  }
  // Allowlist so a faulty server/proxy cannot make diagnostics print secrets.
  return {
    configured: status.configured, revision: status.revision, busy: status.busy,
    recovery_required: status.recovery_required,
    transport: url.startsWith('https:') ? 'https' : 'loopback',
    ready: status.configured && !status.busy && !status.recovery_required,
    live_access_verified: false,
  };
}

export async function configureDesktop({ project, workerEnv, server, node = process.execPath, replace = false, localVault }) {
  project = await realpath(project);
  if (!(await lstat(project)).isDirectory()) throw fail('Select a project directory');
  // Validate the selected path before realpath so symlinks are refused.
  const worker = await readPrivateEnv(workerEnv);
  if (!worker.CODEX_VAULT_TOKEN || worker.VAULT_ENCRYPTION_KEY || worker.VAULT_ADMIN_TOKEN) {
    throw fail('Select worker.env, not the private vault administrator configuration');
  }
  workerValues(worker);
  workerEnv = await realpath(workerEnv);
  server = await realpath(server);
  node = await realpath(node);
  const path = join(project, '.devin', 'mcp_config.local.json');
  await parent(path);
  let config = {};
  let exists = false;
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024) throw fail('Invalid existing MCP configuration');
    exists = true;
    config = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw fail('Cannot read the existing MCP configuration; it was not changed');
  }
  if (!object(config) || (config.mcpServers !== undefined && !object(config.mcpServers))) throw fail('Invalid MCP configuration shape');
  const entry = { command: node, args: [server, '--env', workerEnv] };
  if (localVault) entry.args.push('--local-vault', await realpath(localVault));
  const existing = config.mcpServers?.['codex-on-devin'];
  if (existing && JSON.stringify(existing) !== JSON.stringify(entry) && !replace) {
    throw fail('A different codex-on-devin entry exists. Review it and pass --replace to update only that entry.');
  }
  config.mcpServers = { ...config.mcpServers, 'codex-on-devin': entry };
  const content = `${JSON.stringify(config, null, 2)}\n`;
  if (exists) await atomicWrite(path, content);
  else await exclusiveFiles([[path, content]]);
  return { configured: true, restart_session: true };
}
