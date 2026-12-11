import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const CODEX_VERSION = '0.177.1';
export const CODEX_PACKAGE = `@openai/codex@${CODEX_VERSION}`;

export function codexCommand(env = process.env) {
  if (env.CODEX_BINARY) return { command: env.CODEX_BINARY, prefix: [] };
  // The blueprint installs this dedicated version. Do not pick an unrelated
  // global Codex or let an upgrade silently change the worker's CLI version.
  const root = join(env.HOME ?? homedir(), '.local', 'share', 'codex-on-devin', `cli-${CODEX_VERSION}`);
  const binary = join(root, 'bin', 'codex');
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'lib/node_modules/@openai/codex/package.json'), 'utf8'));
    if (pkg.version === CODEX_VERSION && existsSync(binary)) return { command: binary, prefix: [] };
  } catch { /* No matching preinstall: use the pinned npx package. */ }
  return { command: 'npx', prefix: ['-y', CODEX_PACKAGE] };
}
