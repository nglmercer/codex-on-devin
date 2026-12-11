#!/usr/bin/env node
import { exportConnection } from '../src/operator.mjs';
import { argumentsFor, operatorCommand, required } from '../src/cli.mjs';

await operatorCommand(async () => {
  const args = argumentsFor({ from: { type: 'string' }, output: { type: 'string' }, url: { type: 'string' } });
  if (args.help) {
    console.log('npm run connect -- --from /private/worker.env --url https://vault.example.com --output /private/cloud.env\nReuses the existing worker token. Does not contact or modify the vault or perform a login.');
    return;
  }
  const result = await exportConnection({ source: required(args.from, 'from'), output: required(args.output, 'output'), url: required(args.url, 'url') });
  console.log(`Saved a private ${result.transport} worker connection. The original configuration and account are unchanged.`);
});
