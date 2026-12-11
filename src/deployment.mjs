import { readFileSync } from 'node:fs';
import { vaultUrl } from './vault-client.mjs';
import { SafeError } from './files.mjs';

// An operator-prepared blueprint declares Cloud mode. This is guidance, not
// platform attestation or a security boundary for arbitrary shell commands.
export function declaredCloudSession(env = process.env) {
  return env.CODEX_DEVIN_EXECUTION === 'cloud';
}

// Generated in a Cloud distribution, never a credential. Normal source/local
// installations have no cloud.json and keep the explicit personal connection.
export function preparedCloudEnvironment() {
  let settings;
  try { settings = readFileSync(new URL('../deploy/cloud.json', import.meta.url), 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new SafeError('CONFIG', 'Cannot read the Cloud deployment settings');
  }
  try {
    const value = JSON.parse(settings);
    const url = vaultUrl(value.url);
    if (!url.startsWith('https:') || value.auth !== 'devin-oidc' || Object.keys(value).sort().join(',') !== 'auth,url') throw new Error();
    return { CODEX_VAULT_URL: url, CODEX_VAULT_AUTH: 'devin-oidc' };
  } catch { throw new SafeError('CONFIG', 'Invalid Cloud deployment settings'); }
}


export function preparedSessionMode() {
  let settings;
  try { settings = readFileSync(new URL('../deploy/session.json', import.meta.url), 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return false;
    throw new SafeError('CONFIG', 'Cannot read the session-only Cloud settings');
  }
  try {
    const value = JSON.parse(settings);
    if (value.auth !== 'session' || Object.keys(value).join() !== 'auth' || preparedCloudEnvironment()) throw new Error();
  } catch { throw new SafeError('CONFIG', 'Invalid session-only Cloud settings; install exactly one Cloud distribution'); }
  return true;
}

export function connectionEnvironment(env = process.env) {
  const prepared = preparedCloudEnvironment();
  return prepared ? { ...env, ...prepared } : env;
}
