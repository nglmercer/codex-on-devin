import { VaultClient, vaultUrl } from './vault-client.mjs';
import { devinToken } from './devin-identity.mjs';
import { SafeError } from './files.mjs';
import { connectionEnvironment } from './deployment.mjs';

export function workerClient(env = process.env) {
  env = connectionEnvironment(env);
  if (env.CODEX_VAULT_AUTH === 'devin-oidc') {
    const url = vaultUrl(env.CODEX_VAULT_URL);
    if (!url.startsWith('https:')) throw new SafeError('CONFIG', 'Devin workload identity requires an HTTPS vault');
    return new VaultClient(url, () => devinToken(url));
  }
  if (env.CODEX_VAULT_AUTH && env.CODEX_VAULT_AUTH !== 'token') throw new SafeError('CONFIG', 'Unknown vault authentication mode');
  return new VaultClient(env.CODEX_VAULT_URL, env.CODEX_VAULT_TOKEN);
}
