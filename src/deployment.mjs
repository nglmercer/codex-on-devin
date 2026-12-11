import { readFileSync } from 'node:fs';
import { vaultUrl } from './vault-client.mjs';
import { SafeError } from './files.mjs';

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

export function connectionEnvironment(env = process.env) {
  const prepared = preparedCloudEnvironment();
  return prepared ? { ...env, ...prepared } : env;
}
