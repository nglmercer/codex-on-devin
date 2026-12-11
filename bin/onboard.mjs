#!/usr/bin/env node
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { argumentsFor, operatorCommand } from '../src/cli.mjs';
import { localOnboarding } from '../src/local-onboarding.mjs';
import { configureDesktop } from '../src/operator.mjs';

await operatorCommand(async () => {
  const args = argumentsFor({ local: { type: 'boolean' }, dir: { type: 'string' }, project: { type: 'string' }, replace: { type: 'boolean' } });
  if (args.help) {
    console.log('Prepared Cloud bundle: npm run onboard\nLocal: npm run onboard -- --local [--dir /existing/private/vault] [--project /project] [--replace]\nCreates/reuses a private vault, starts it when needed, runs the official login only if absent, and configures the project MCP. No inference is performed.');
    return;
  }
  if (!args.local) {
    if (args.dir || args.project || args.replace) throw new Error('Local options require --local');
    await import('./setup.mjs');
    return;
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
