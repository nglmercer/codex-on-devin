#!/usr/bin/env node
import { configureVault } from '../src/operator.mjs';
import { argumentsFor, operatorCommand } from '../src/cli.mjs';

await operatorCommand(async () => {
  const args = argumentsFor({ dir: { type: 'string' }, url: { type: 'string' } });
  if (args.help) {
    console.log('npm run configure -- --dir /private/vault --url http://127.0.0.1:8787');
    return;
  }
  await configureVault({ directory: args.dir ?? '.', url: args.url });
  console.log('Created vault.env and worker.env with private permissions. Keep vault.env on the vault host; use only worker.env values in Devin.');
});
