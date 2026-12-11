import { spawn } from 'node:child_process';
import { open, lstat, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { configureVault, readPrivateEnv } from './operator.mjs';
import { VaultClient, vaultUrl } from './vault-client.mjs';
import { SafeError, privateDir } from './files.mjs';

async function startVault(env, directory) {
  const inherited = { ...process.env };
  for (const name of Object.keys(inherited)) {
    if (/^(VAULT_|CODEX_VAULT_|PORT$)/.test(name)) delete inherited[name];
  }
  const log = await open(join(directory, 'vault.log'), 'a', 0o600);
  try {
    const child = spawn(process.execPath, [new URL('../server/vault.mjs', import.meta.url).pathname], {
      cwd: directory, env: { ...inherited, ...env, VAULT_DATA_DIR: resolve(directory, env.VAULT_DATA_DIR ?? 'data') },
      detached: true, stdio: ['ignore', log.fd, log.fd],
    });
    await new Promise((done, reject) => { child.once('spawn', done); child.once('error', reject); });
    child.unref();
  } finally { await log.close(); }
}

export async function prepareLocalVault({ directory, expectedConnection, makeClient = (env) => new VaultClient(env.CODEX_VAULT_URL, env.VAULT_TOKEN), launch = startVault }) {
  directory = resolve(directory);
  await privateDir(directory);
  const path = join(directory, 'vault.env');
  try { await lstat(path); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (expectedConnection) throw new SafeError('CONFIG', 'The selected local vault configuration is missing. Restore its existing configuration; no new keys were generated.');
    try {
      await lstat(join(directory, 'data', 'vault.enc.json'));
      throw new SafeError('CONFIG', 'Encrypted state already exists. Restore its original configuration instead of generating new keys.');
    } catch (stateError) { if (stateError.code !== 'ENOENT') throw stateError; }
    await configureVault({ directory });
  }
  const env = await readPrivateEnv(path);
  if (expectedConnection && (expectedConnection.CODEX_VAULT_TOKEN !== env.VAULT_TOKEN
    || vaultUrl(expectedConnection.CODEX_VAULT_URL) !== vaultUrl(env.CODEX_VAULT_URL))) {
    throw new SafeError('CONFIG', 'The selected worker and local vault do not belong to the same connection');
  }
  const url = new URL(vaultUrl(env.CODEX_VAULT_URL));
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new SafeError('CONFIG', 'Automatic local startup requires the existing loopback vault configuration');
  }
  // Fail rather than start a second authority when another vault answers on
  // this port, or when state exists but the selected key/token is wrong.
  const client = makeClient(env);
  try { await client.request('/v1/status'); return { env, directory }; }
  catch (error) { if (error.code !== 'VAULT_UNREACHABLE') throw error; }
  await launch(env, directory);
  for (let attempt = 0; attempt < 25; attempt++) {
    try { await client.request('/v1/status'); return { env, directory }; }
    catch (error) { if (error.code !== 'VAULT_UNREACHABLE') throw error; }
    await delay(200);
  }
  throw new SafeError('VAULT_UNREACHABLE', 'Local vault could not start. Check the private vault.log and existing writer.lock; no lock or account was recovered.');
}

export async function localOnboarding({ directory, project, replace = false, onboard, configure }) {
  await privateDir(directory);
  const lock = join(directory, 'onboarding.lock');
  let handle;
  try { handle = await open(lock, 'wx', 0o600); }
  catch { throw new SafeError('BUSY', 'Local onboarding is already running or was interrupted. Confirm that it stopped before removing onboarding.lock.'); }
  try {
    const prepared = await prepareLocalVault({ directory });
    await onboard(prepared.env);
    if (process.exitCode) return;
    await configure({ project, workerEnv: join(directory, 'worker.env'), localVault: directory, replace });
  } finally {
    await handle.close();
    await rm(lock, { force: true });
  }
}
