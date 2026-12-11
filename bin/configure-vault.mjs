#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { open, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { vaultUrl } from '../src/vault-client.mjs';

const args = process.argv.slice(2);
const value = (key, fallback) => args.includes(key) ? args[args.indexOf(key) + 1] : fallback;
const directory = resolve(value('--dir', '.'));
const url = vaultUrl(value('--url', 'http://127.0.0.1:8787'));
const token = randomBytes(32).toString('hex');
const admin = randomBytes(32).toString('hex');
await mkdir(directory, { recursive: true, mode: 0o700 });
// Exclusive creation: rerunning must never rotate a deployed key accidentally.
const handle = await open(join(directory, 'vault.env'), 'wx', 0o600);
try {
  await handle.writeFile([
    `VAULT_ENCRYPTION_KEY=${randomBytes(32).toString('hex')}`,
    `VAULT_TOKEN=${token}`, `VAULT_ADMIN_TOKEN=${admin}`, `CODEX_VAULT_URL=${url}`,
    'VAULT_DATA_DIR=./data', 'VAULT_HOST=127.0.0.1', 'PORT=8787', '',
  ].join('\n'));
} finally { await handle.close(); }
const worker = await open(join(directory, 'worker.env'), 'wx', 0o600);
try { await worker.writeFile(`CODEX_VAULT_URL=${url}\nCODEX_VAULT_TOKEN=${token}\n`); }
finally { await worker.close(); }
process.stdout.write('Created vault.env and worker.env with private permissions. Keep vault.env on the vault host; use only worker.env values in Devin.\n');
