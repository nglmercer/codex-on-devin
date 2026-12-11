#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { configureDesktop } from '../src/operator.mjs';
import { argumentsFor, operatorCommand, required } from '../src/cli.mjs';

await operatorCommand(async () => {
  const args = argumentsFor({ project: { type: 'string' }, 'worker-env': { type: 'string' }, replace: { type: 'boolean' } });
  if (args.help) {
    console.log('npm run desktop:configure -- --project /path/to/project --worker-env /private/worker.env [--replace]\nPreserves other MCP servers. Saves only absolute paths, no tokens or permission preapprovals.');
    return;
  }
  await configureDesktop({ project: required(args.project, 'project'), workerEnv: required(args['worker-env'], 'worker-env'),
    server: fileURLToPath(new URL('./worker.mjs', import.meta.url)), replace: args.replace });
  console.log('Configured the local project MCP. Open a new Devin session to load it. Keep this plugin checkout and the private env file at their current paths.');
});
