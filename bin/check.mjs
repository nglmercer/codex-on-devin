import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = new URL('..', import.meta.url).pathname;
async function scan(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    if (item.name.startsWith('.') || item.name === 'data' || item.name === 'node_modules') continue;
    const path = join(directory, item.name);
    if (item.isDirectory()) await scan(path);
    else if (item.name.endsWith('.mjs')) {
      const result = spawnSync(process.execPath, ['--check', path], { stdio: 'inherit' });
      if (result.status !== 0) process.exitCode = 1;
    }
  }
}
await scan(root);
const manifest = JSON.parse(await readFile(join(root, '.devin-plugin/plugin.json'), 'utf8'));
const metadata = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
if (manifest.name !== metadata.name || manifest.version !== metadata.version || !manifest.mcpServers?.[metadata.name]) {
  throw new Error('Plugin manifest differs from package metadata');
}
const shell = spawnSync('bash', ['-n', join(root, 'server/launch.sh')], { stdio: 'inherit' });
if (shell.status !== 0) process.exitCode = 1;
if (!process.exitCode) process.stdout.write('JavaScript, launcher and manifest checks passed.\n');
