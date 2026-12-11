#!/usr/bin/env node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { VaultClient } from '../src/vault-client.mjs';
import { readCredentials, SafeError } from '../src/files.mjs';
import { childEnvironment } from '../src/jobs.mjs';
import { codexCommand } from '../src/codex-command.mjs';
import { workerClient } from '../src/connection.mjs';
import { connectionEnvironment } from '../src/deployment.mjs';

const args = process.argv.slice(2);
let temporary;
try {
  const env = connectionEnvironment(process.env);
  const url = env.CODEX_VAULT_URL;
  const client = workerClient({ ...env, CODEX_VAULT_TOKEN: env.VAULT_TOKEN ?? env.CODEX_VAULT_TOKEN });
  const persistentCloud = env.CODEX_VAULT_AUTH === 'devin-oidc';
  const admin = () => env.CODEX_VAULT_AUTH === 'devin-oidc' ? client : new VaultClient(url, env.VAULT_ADMIN_TOKEN);
  if (persistentCloud && args.some((arg) => arg !== '--confirm-private-session')) {
    throw new SafeError('CONFIG', 'Cloud onboarding accepts only --confirm-private-session; account import, replacement and recovery stay on the trusted vault host.');
  }
  const status = await client.request('/v1/status');
  if (persistentCloud && status.recovery_required) throw new SafeError('RECOVERY_REQUIRED', 'The vault operator must resolve recovery before Cloud onboarding.');
  if (persistentCloud && status.busy) throw new SafeError('BUSY', 'Another worker is using this login. Wait; no new authorization is needed.');
  if (args.includes('--recover')) {
    if (!args.includes('--confirm-worker-stopped')) throw new Error('Stop the previous worker first, then pass --confirm-worker-stopped');
    await admin().request('/v1/recover', { confirm_previous_worker_stopped: true });
    process.stdout.write('Lease recovered. The latest saved credentials will be used on the next job.\n');
  } else {
    if (status.configured && !args.includes('--replace')) {
      process.stdout.write('Account already configured; no login needed.\n');
      process.exitCode = 0;
    } else {
      if (persistentCloud && (!args.includes('--confirm-private-session') || !process.stdin.isTTY || !process.stdout.isTTY)) {
        throw new SafeError('NOT_CONFIGURED', 'In the trusted private VM terminal, run npm run onboard -- --confirm-private-session and complete official device authorization yourself. Do not run this in an agent command or share the code in chat.');
      }
      if (status.busy) throw new Error('A worker holds the account lease; wait for it to stop');
      let auth;
      if (args.includes('--auth-file')) {
        const file = args[args.indexOf('--auth-file') + 1];
        if (!file) throw new Error('Missing --auth-file path');
        auth = await readCredentials(file);
      } else {
        temporary = await mkdtemp(join(tmpdir(), 'codex-on-devin-login-'));
        await writeFile(join(temporary, 'config.toml'), 'cli_auth_credentials_store = "file"\nforced_login_method = "chatgpt"\n', { mode: 0o600 });
        const { command, prefix } = codexCommand();
        const exitCode = await new Promise((done, reject) => {
          const child = spawn(command, [...prefix, '--no-daemon', '-c', 'forced_login_method="chatgpt"',
            '-c', 'cli_auth_credentials_store="file"', 'login', '--device-auth'], {
            env: childEnvironment(process.env, temporary), stdio: 'inherit',
          });
          child.on('error', () => reject(new Error('Cannot launch Codex; install Node 22+ and check npx')));
          child.on('close', done);
        });
        if (exitCode !== 0) throw new Error('Codex login did not complete');
        auth = await readCredentials(join(temporary, 'auth.json'));
      }
      await admin().request('/v1/credentials', {
        credentials: auth, ...(status.configured ? { expected_revision: status.revision } : {}),
      }, 'PUT');
      process.stdout.write('ChatGPT account saved. New Devin sessions reuse it without another login.\n');
    }
  }
} catch (error) {
  // Never dump HTTP objects, auth payloads or the subprocess environment.
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
} finally {
  if (temporary) await rm(temporary, { recursive: true, force: true });
}
