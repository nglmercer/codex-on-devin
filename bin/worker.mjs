#!/usr/bin/env node
import { argumentsFor, required } from '../src/cli.mjs';
import { readPrivateEnv } from '../src/operator.mjs';
import { VaultClient } from '../src/vault-client.mjs';
import { prepareLocalVault } from '../src/local-onboarding.mjs';

try {
  const args = argumentsFor({ env: { type: 'string' }, 'local-vault': { type: 'string' } });
  const env = await readPrivateEnv(required(args.env, 'env'));
  // Node --env-file gives inherited variables priority. A Desktop process may
  // carry an old connection, so explicitly select the intended file instead.
  new VaultClient(env.CODEX_VAULT_URL, env.CODEX_VAULT_TOKEN);
  if (args['local-vault']) await prepareLocalVault({ directory: args['local-vault'], expectedConnection: env });
  process.env.CODEX_VAULT_AUTH = 'token';
  process.env.CODEX_VAULT_URL = env.CODEX_VAULT_URL;
  process.env.CODEX_VAULT_TOKEN = env.CODEX_VAULT_TOKEN;
  if (env.CODEX_BINARY) process.env.CODEX_BINARY = env.CODEX_BINARY;
  await import('../server/server.mjs');
} catch {
  process.stderr.write('Cannot start the worker. Check the selected private env file and connection settings.\n');
  process.exitCode = 1;
}
