#!/usr/bin/env node
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { argumentsFor, operatorCommand } from '../src/cli.mjs';
import { localOnboarding } from '../src/local-onboarding.mjs';
import { configureDesktop, connectionStatus } from '../src/operator.mjs';
import { declaredCloudSession, preparedCloudEnvironment, preparedSessionMode } from '../src/deployment.mjs';
import { SafeError } from '../src/files.mjs';
import { onboardingFailure } from '../src/onboarding-status.mjs';

await operatorCommand(async () => {
  const args = argumentsFor({ 'confirm-private-session': { type: 'boolean' }, check: { type: 'boolean' }, local: { type: 'boolean' }, dir: { type: 'string' }, project: { type: 'string' }, replace: { type: 'boolean' } });
  if (args.help) {
    console.log('Noninteractive preflight: npm run --silent onboard -- --check\nPrepared Cloud bundle: npm run onboard -- --confirm-private-session (trusted VM terminal; skips authorization if already configured)\nLocal: npm run onboard -- --local [--dir /existing/private/vault] [--project /project] [--replace]\nNo inference is performed.');
    return;
  }
  if (preparedSessionMode()) throw new SafeError('CONFIG', 'This bundle uses VM-only authorization. Run verify or session:login; no vault is used.');
  if (args.check) {
    if (args.local || args.dir !== undefined || args.project !== undefined || args.replace || args['confirm-private-session']) {
      throw new SafeError('CONFIG', '--check cannot be combined with local onboarding options');
    }
    try {
      const status = await connectionStatus({ env: process.env });
      console.log(JSON.stringify(status));
      if (!status.ready) process.exitCode = 2;
    } catch (error) {
      console.log(JSON.stringify(onboardingFailure(error, { authCheck: true })));
      process.exitCode = 1;
    }
    return;
  }
  if (!args.local) {
    if (args.dir || args.project || args.replace) throw new Error('Local options require --local');
    await import('./setup.mjs');
    return;
  }
  if (args['confirm-private-session']) throw new SafeError('CONFIG', 'Use --confirm-private-session without --local for prepared Cloud onboarding.');
  if (preparedCloudEnvironment() || declaredCloudSession()) {
    throw new SafeError('CONFIG', 'This Cloud installation cannot create a local vault. Reuse the configured HTTPS vault.');
  }
  // The outer CLI owns these arguments; setup must not reinterpret --replace
  // (which here concerns only the MCP entry) as replacing a ChatGPT account.
  process.argv = process.argv.slice(0, 2);
  await localOnboarding({ directory: resolve(args.dir ?? join(homedir(), '.local/share/codex-on-devin/vault')),
    project: args.project ?? process.cwd(), replace: args.replace,
    onboard: async (env) => { Object.assign(process.env, env, { CODEX_VAULT_AUTH: 'token' }); await import('./setup.mjs'); },
    configure: (options) => configureDesktop({ ...options, server: fileURLToPath(new URL('./worker.mjs', import.meta.url)) }),
  });
  if (!process.exitCode) console.log('Ready. Open a new Devin session; the saved account will be reused automatically.');
});
