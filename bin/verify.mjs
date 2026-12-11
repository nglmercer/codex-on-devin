#!/usr/bin/env node
import { isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { argumentsFor } from '../src/cli.mjs';
import { readPrivateEnv, connectionStatus } from '../src/operator.mjs';
import { SafeError } from '../src/files.mjs';
import { declaredCloudSession, preparedCloudEnvironment, preparedSessionMode } from '../src/deployment.mjs';
import { onboardingFailure } from '../src/onboarding-status.mjs';
import { sessionStatus } from '../src/session-auth.mjs';

const help = `Check the existing login store without login, inference, a lease, or changes.
Prepared Cloud VM (vault or session-only): npm run --silent verify
Trusted PC: npm run --silent verify -- --local [--env /absolute/path/to/worker.env]
Exit 0: saved login available. Exit 2: login store is not ready. Exit 1: check failed.`;

try {
  const { help: showHelp, local, env: file } = argumentsFor({
    local: { type: 'boolean' }, env: { type: 'string' },
  });
  if (showHelp) {
    console.log(help);
  } else {
    const prepared = preparedCloudEnvironment();
    const session = preparedSessionMode();
    if (file !== undefined && (!local || !isAbsolute(file))) {
      throw new SafeError('CONFIG', 'Use --env with an absolute path only with --local, on the trusted PC.');
    }
    if (local && (prepared || session || declaredCloudSession())) {
      throw new SafeError('CONFIG', 'This is a Cloud installation. Run verify without --local in the Cloud VM, or use --local on the trusted PC.');
    }
    if (!local && !prepared && !session) {
      throw new SafeError('CONFIG', 'No prepared Cloud bundle here. For Devin Cloud use the operator-prepared OIDC bundle. On the trusted PC use verify --local.');
    }
    let env = process.env;
    if (local) {
      const selected = file ?? join(homedir(), '.local/share/codex-on-devin/vault/worker.env');
      try { env = await readPrivateEnv(selected); }
      catch { throw new SafeError('CONFIG', 'Cannot read the existing local worker configuration. Use --local --env with the operator-selected private worker.env; do not search for or print it.'); }
      if (env.VAULT_ADMIN_TOKEN || env.VAULT_ENCRYPTION_KEY || env.VAULT_TOKEN) {
        throw new SafeError('CONFIG', 'Use the local worker.env, not the vault administrator configuration.');
      }
    }
    const status = session ? await sessionStatus(resolve(process.env.CODEX_PLUGIN_HOME ?? join(homedir(), '.codex-on-devin'))) : await connectionStatus({ env });
    console.log(JSON.stringify({ ...status, checked_via: 'terminal',
      installation: session ? 'session_only' : prepared ? 'prepared_cloud' : 'local_worker' }));
    if (!status.ready) process.exitCode = 2;
  }
} catch (error) {
  const invalidArgs = error?.code?.startsWith('ERR_PARSE_ARGS_');
  const diagnostic = invalidArgs ? new SafeError('CONFIG', 'Invalid verify arguments. Run npm run --silent verify -- --help.') : error;
  console.log(JSON.stringify(onboardingFailure(diagnostic, { authCheck: true })));
  process.exitCode = 1;
}
