#!/usr/bin/env node
import { readPrivateEnv, connectionStatus } from '../src/operator.mjs';
import { argumentsFor, operatorCommand } from '../src/cli.mjs';

await operatorCommand(async () => {
  const args = argumentsFor({ env: { type: 'string' } });
  if (args.help) {
    console.log('npm run doctor -- --env /private/cloud.env\nOr: node --env-file=/private/worker.env bin/doctor.mjs\nChecks only authenticated status. No inference, login, lease, recovery or credential download.');
    return;
  }
  const status = await connectionStatus({ env: args.env ? await readPrivateEnv(args.env) : process.env });
  console.log(JSON.stringify(status));
  if (!status.ready) process.exitCode = 2;
});
