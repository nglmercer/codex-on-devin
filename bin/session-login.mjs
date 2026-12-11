#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { argumentsFor, operatorCommand } from '../src/cli.mjs';
import { privateDir, SafeError } from '../src/files.mjs';
import { preparedSessionMode } from '../src/deployment.mjs';
import { codexCommand } from '../src/codex-command.mjs';
import { childEnvironment } from '../src/jobs.mjs';
import { lockSession, sessionHome, sessionStatus, sessionCredentials } from '../src/session-auth.mjs';

await operatorCommand(async () => {
  const args = argumentsFor({ check: { type: 'boolean' }, 'confirm-private-session': { type: 'boolean' } });
  if (args.help) {
    console.log('npm run session:login -- --check (read-only)\nnpm run session:login -- --confirm-private-session (you complete official device authorization)');
    return;
  }
  if (!preparedSessionMode()) throw new SafeError('CONFIG', 'Use only the Cloud session-only distribution. This command does not change vault installations.');
  const root = resolve(process.env.CODEX_PLUGIN_HOME ?? join(homedir(), '.codex-on-devin'));
  const status = await sessionStatus(root);
  if (args.check || status.ready) {
    if (args['confirm-private-session'] && args.check) throw new SafeError('CONFIG', 'Use either --check or --confirm-private-session.');
    console.log(JSON.stringify(status));
    if (!status.ready) process.exitCode = 2;
    return;
  }
  if (!args['confirm-private-session'] || !process.stdin.isTTY || !process.stdout.isTTY) {
    throw new SafeError('SESSION_LOGIN_REQUIRED', 'Run the command yourself in the trusted private VM terminal. Enter its device code only at https://auth.openai.com/codex/device. Do not run this in an agent tool or send its code into chat.');
  }
  const unlock = await lockSession(root);
  try {
    if (!(await sessionCredentials(root))) {
      const home = sessionHome(root);
      await privateDir(home);
      console.log('Open https://auth.openai.com/codex/device on a device you already use with ChatGPT and enter the code Codex prints below. Do not share the code.');
      const { command, prefix } = codexCommand();
      const code = await new Promise((done, fail) => {
        const child = spawn(command, [...prefix, '--no-daemon', '-c', 'forced_login_method="chatgpt"',
          '-c', 'cli_auth_credentials_store="file"', 'login', '--device-auth'],
        { cwd: home, env: childEnvironment(process.env, home), stdio: 'inherit' });
        const forwardSignal = () => child.kill('SIGTERM');
        // Keep the lock until the login process exits, even if the terminal
        // sends Ctrl+C or the operator closes it during authorization.
        for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, forwardSignal);
        let spawnFailed = false;
        child.once('error', () => { spawnFailed = true; });
        child.once('close', (exitCode) => {
          for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(signal, forwardSignal);
          if (spawnFailed) fail(new SafeError('SESSION_LOGIN_REQUIRED', 'Cannot start Codex CLI in this VM. Check the Linux toolchain.'));
          else done(exitCode);
        });
      });
      if (code !== 0 || !(await sessionCredentials(root))) {
        throw new SafeError('SESSION_LOGIN_REQUIRED', 'Official device authorization did not complete. If Codex reports that device authorization is disabled, enable device-code sign-in in ChatGPT security settings. Retry only in the private VM terminal.');
      }
    }
  } finally { await unlock(); }
  console.log(JSON.stringify(await sessionStatus(root)));
});
