import { constants } from 'node:fs';
import { open, lstat, mkdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateDir, SafeError, validateCredentials } from './files.mjs';
import { onboardingStatus } from './onboarding-status.mjs';

export const sessionHome = (home) => join(home, 'session-codex');
const DEVICE_URL = 'https://auth.openai.com/codex/device';
const launcher = fileURLToPath(new URL('../server/launch.sh', import.meta.url));
const shellQuote = (value) => "'" + value.replaceAll("'", "'\"'\"'") + "'";

function deviceLogin(home) {
  return {
    verification_url: DEVICE_URL,
    terminal_command: `env CODEX_PLUGIN_HOME=${shellQuote(home)} bash ${shellQuote(launcher)} --device-login`,
    code_delivery: 'private_vm_terminal',
  };
}

async function ownedPrivateDir(path) {
  const info = await lstat(path);
  if (!info.isDirectory() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) {
    throw new SafeError('SESSION_AUTH_INVALID', 'The session authentication directory is not private. Use a new trusted VM or ask the operator.');
  }
}

export async function sessionCredentials(home) {
  const path = sessionHome(home);
  let handle;
  try {
    await ownedPrivateDir(home);
    await ownedPrivateDir(path);
    handle = await open(join(path, 'auth.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile() || info.size > 128 * 1024 || (info.mode & 0o077)
      || (process.getuid && info.uid !== process.getuid())) throw new Error();
    return validateCredentials(JSON.parse(await handle.readFile('utf8')));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new SafeError('SESSION_AUTH_INVALID', 'The VM’s stored Codex login is invalid or not private. Do not copy, print, or overwrite the cache; review it on this trusted VM or use a new one.');
  } finally { await handle?.close(); }
}

const lockPath = (home) => join(home, 'session-auth.lock');
async function sessionBusy(home) {
  try { await lstat(lockPath(home)); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

export async function sessionStatus(home) {
  const busy = await sessionBusy(home);
  const configured = busy ? null : Boolean(await sessionCredentials(home));
  if (busy) {
    return {
      configured, busy: true, recovery_required: false, next_action: 'wait',
      guidance: 'A login or task holds the VM session lock. Wait; if the VM was interrupted, stop and confirm it is idle before troubleshooting.',
      request_device_login: false, ready: false, live_access_verified: false,
      auth_scope: 'session', location: 'devin_cloud_vm', persists_across_vms: false,
    };
  }
  const status = onboardingStatus({ configured, revision: 0, busy, recovery_required: false });
  delete status.revision;
  return {
    ...status, auth_scope: 'session', login_reuse: 'this_vm_only', location: 'devin_cloud_vm', persists_across_vms: false,
    ...(status.request_device_login ? {
      authorization_location: 'current_cloud_session',
      device_login: deviceLogin(home),
      guidance: 'No Codex login is saved in this VM. If the owner wants to authorize, show the official link and terminal command. The owner runs the command in the private VM terminal and enters its code only on the official page. Do not run it as an agent tool. Recheck status after approval. No PC, vault, or API key is needed.',
    } : { guidance: 'This VM already has a Codex login. No new authorization is needed here. A different VM does not inherit it.' }),
  };
}

export async function lockSession(home) {
  await privateDir(home);
  try { await mkdir(lockPath(home), { mode: 0o700 }); }
  catch (error) {
    if (error.code === 'EEXIST') throw new SafeError('SESSION_BUSY', 'A login or task already holds the VM session lock. Do not remove it unless the previous process is confirmed stopped.');
    throw error;
  }
  return () => rmdir(lockPath(home));
}

export class SessionCredentials {
  constructor(home, remember) {
    this.home = home;
    this.remember = remember;
  }
  async acquire() {
    this.unlock = await lockSession(this.home);
    try {
      const credentials = await sessionCredentials(this.home);
      if (!credentials) throw new SafeError('SESSION_LOGIN_REQUIRED', 'No Codex login is saved in this VM. Run codex_auth_status for the official session login instructions.');
      this.remember(credentials);
      return { ttl_ms: null };
    } catch (error) { await this.release(); throw error; }
  }
  async release() {
    if (this.unlock) {
      const unlock = this.unlock;
      this.unlock = null;
      try {
        // Remember locally rotated secrets before persisting sanitized job metadata.
        const credentials = await sessionCredentials(this.home);
        if (credentials) this.remember(credentials);
      } finally { await unlock(); }
    }
  }
}
