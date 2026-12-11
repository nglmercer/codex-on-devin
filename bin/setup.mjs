#!/usr/bin/env node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { VaultClient } from '../src/vault-client.mjs';
import { readCredentials } from '../src/files.mjs';
import { CODEX_PACKAGE, childEnvironment } from '../src/jobs.mjs';

const args = process.argv.slice(2);
let temporary;
try {
  const url = process.env.CODEX_VAULT_URL;
  const client = new VaultClient(url, process.env.VAULT_TOKEN ?? process.env.CODEX_VAULT_TOKEN);
  const admin = new VaultClient(url, process.env.VAULT_ADMIN_TOKEN);
  const status = await client.request('/v1/status');
  if (args.includes('--recover')) {
    if (!args.includes('--confirm-worker-stopped')) throw new Error('Stop the previous worker first, then pass --confirm-worker-stopped');
    await admin.request('/v1/recover', { confirm_previous_worker_stopped: true });
    process.stdout.write('Lease recovered. The latest saved credentials will be used on the next job.\n');
  } else {
    if (status.configured && !args.includes('--replace')) throw new Error('Account already configured; no login needed. Use --replace only to reconnect an account.');
    if (status.busy) throw new Error('A worker holds the account lease; wait for it to stop');
    let auth;
    if (args.includes('--auth-file')) {
      const file = args[args.indexOf('--auth-file') + 1];
      if (!file) throw new Error('Missing --auth-file path');
      auth = await readCredentials(file);
    } else {
      temporary = await mkdtemp(join(tmpdir(), 'codex-on-devin-login-'));
      await writeFile(join(temporary, 'config.toml'), 'cli_auth_credentials_store = "file"\nforced_login_method = "chatgpt"\n', { mode: 0o600 });
      const command = process.env.CODEX_BINARY ?? 'npx';
      const prefix = process.env.CODEX_BINARY ? [] : ['-y', CODEX_PACKAGE];
      const exitCode = await new Promise((done, reject) => {
        const child = spawn(command, [...prefix, 'login', '--device-auth'], {
          env: childEnvironment(process.env, temporary), stdio: 'inherit',
        });
        child.on('error', () => reject(new Error('Cannot launch Codex; install Node 22+ and check npx')));
        child.on('close', done);
      });
      if (exitCode !== 0) throw new Error('Codex login did not complete');
      auth = await readCredentials(join(temporary, 'auth.json'));
    }
    await admin.request('/v1/credentials', {
      credentials: auth, ...(status.configured ? { expected_revision: status.revision } : {}),
    }, 'PUT');
    process.stdout.write('ChatGPT account saved. New Devin sessions reuse it without another login.\n');
  }
} catch (error) {
  // Never dump HTTP objects, auth payloads or the subprocess environment.
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
} finally {
  if (temporary) await rm(temporary, { recursive: true, force: true });
}
