import { mkdir, lstat, chmod, open, rename, rm, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

export async function privateDir(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Expected a private directory');
  if (process.getuid && info.uid !== process.getuid()) throw new Error('Directory belongs to another user');
  await chmod(path, 0o700);
}

export async function atomicWrite(path, value) {
  const temporary = join(dirname(path), `.write-${randomUUID()}`);
  let handle;
  try {
    handle = await open(temporary, 'wx', 0o600);
    await handle.writeFile(value);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporary, path);
    const directory = await open(dirname(path), 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  } finally {
    await handle?.close();
    await rm(temporary, { force: true });
  }
}

export function validateCredentials(auth) {
  if (!auth || typeof auth !== 'object' || Array.isArray(auth)
    || auth.OPENAI_API_KEY || auth.auth_mode !== 'chatgpt'
    || typeof auth.tokens?.access_token !== 'string' || !auth.tokens.access_token
    || typeof auth.tokens?.refresh_token !== 'string' || !auth.tokens.refresh_token
    || Buffer.byteLength(JSON.stringify(auth)) > 128 * 1024) {
    throw new SafeError('INVALID_CREDENTIALS', 'Expected a Codex ChatGPT auth.json with access and refresh tokens; API keys are not accepted');
  }
  return auth;
}

export async function readCredentials(path) {
  try { return validateCredentials(JSON.parse(await readFile(path, 'utf8'))); }
  catch { throw new SafeError('INVALID_CREDENTIALS', 'Cannot read a valid private Codex ChatGPT auth cache'); }
}

export class SafeError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
