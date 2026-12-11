import { readFile, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { privateDir, atomicWrite, validateCredentials, SafeError } from './files.mjs';

// One account, one writer. Expired leases are quarantined rather than silently
// reassigned: a disconnected worker might still hold a rotating refresh token.
export class VaultStore {
  static async open({ directory, key, ttlMs = 90_000, now = Date.now }) {
    if (!/^[a-f0-9]{64}$/i.test(key ?? '')) throw new Error('VAULT_ENCRYPTION_KEY must be 32 bytes in hex');
    await privateDir(directory);
    const lock = join(directory, 'writer.lock');
    let handle;
    try { handle = await open(lock, 'wx', 0o600); }
    catch { throw new Error('Vault directory is locked; stop the previous vault before removing writer.lock'); }
    const store = new VaultStore(directory, Buffer.from(key, 'hex'), ttlMs, now, lock, handle);
    try {
      try {
        const sealed = JSON.parse(await readFile(store.path, 'utf8'));
        const decipher = createDecipheriv('aes-256-gcm', store.key, Buffer.from(sealed.iv, 'base64'));
        decipher.setAAD(Buffer.from('codex-on-devin:v1'));
        decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
        store.state = JSON.parse(Buffer.concat([
          decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final(),
        ]).toString('utf8'));
        if (store.state.version !== 1) throw new Error('Unknown vault format');
        if (store.state.credentials) validateCredentials(store.state.credentials);
      } catch (error) {
        if (error.code !== 'ENOENT') throw new Error('Cannot decrypt vault; check the encryption key and data volume');
      }
      return store;
    } catch (error) { await store.close(); throw error; }
  }

  constructor(directory, key, ttlMs, now, lock, handle) {
    Object.assign(this, { key, ttlMs, now, lock, handle });
    this.path = join(directory, 'vault.enc.json');
    this.state = { version: 1, revision: 0, credentials: null, lease: null };
    this.queue = Promise.resolve();
  }

  async save() {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from('codex-on-devin:v1'));
    const data = Buffer.concat([cipher.update(JSON.stringify(this.state)), cipher.final()]);
    await atomicWrite(this.path, JSON.stringify({
      iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64'),
    }));
  }

  async transact(action, input = {}) {
    const operation = this.queue.then(async () => {
      const before = structuredClone(this.state);
      try { return await this.apply(action, input); }
      catch (error) { this.state = before; throw error; }
    });
    this.queue = operation.catch(() => {});
    return operation;
  }

  status() {
    return {
      configured: Boolean(this.state.credentials), revision: this.state.revision,
      busy: Boolean(this.state.lease),
      recovery_required: Boolean(this.state.lease && this.state.lease.expires <= this.now()),
    };
  }

  async apply(action, input) {
    const state = this.state;
    if (action === 'status') return this.status();
    if (action === 'import' || action === 'initialize') {
      if (action === 'initialize' && state.credentials) throw new SafeError('ALREADY_CONFIGURED', 'Reconnect the account using the operator procedure', 409);
      if (state.lease) throw new SafeError('BUSY', 'A worker owns the account', 409);
      if (state.credentials && input.expected_revision !== state.revision) {
        throw new SafeError('REVISION_CONFLICT', 'Credentials exist; explicit revision required to replace them', 409);
      }
      state.credentials = structuredClone(validateCredentials(input.credentials));
      state.revision++;
    } else if (action === 'acquire') {
      if (!state.credentials) throw new SafeError('NOT_CONFIGURED', 'Run npm run setup on your trusted computer first', 409);
      if (state.lease) throw new SafeError(
        state.lease.expires <= this.now() ? 'RECOVERY_REQUIRED' : 'BUSY',
        state.lease.expires <= this.now()
          ? 'Previous worker lost its lease; stop that worker before recovering the vault'
          : 'Another Devin session is using this account; retry after its job finishes', 409,
      );
      state.lease = { id: randomUUID(), expires: this.now() + this.ttlMs };
      await this.save();
      return { lease_id: state.lease.id, revision: state.revision, credentials: state.credentials, ttl_ms: this.ttlMs };
    } else if (action === 'heartbeat' || action === 'release') {
      if (!state.lease || input.lease_id !== state.lease.id) throw new SafeError('LEASE_LOST', 'Account lease is no longer valid', 409);
      if (action === 'heartbeat' && state.lease.expires <= this.now()) {
        throw new SafeError('LEASE_EXPIRED', 'Lease expired; stop the Codex worker before releasing it', 409);
      }
      if (input.revision !== state.revision) throw new SafeError('REVISION_CONFLICT', 'Credential revision changed', 409);
      if (input.credentials) {
        validateCredentials(input.credentials);
        if (JSON.stringify(input.credentials) !== JSON.stringify(state.credentials)) {
          state.credentials = structuredClone(input.credentials);
          state.revision++;
        }
      }
      if (action === 'release') state.lease = null;
      else state.lease.expires = this.now() + this.ttlMs;
    } else if (action === 'recover') {
      if (input.confirm_previous_worker_stopped !== true) throw new SafeError('CONFIRM_REQUIRED', 'Confirm that the previous worker has stopped');
      state.lease = null;
    } else throw new SafeError('NOT_FOUND', 'Unknown operation', 404);
    await this.save();
    return { ...this.status(), ttl_ms: this.ttlMs };
  }

  async close() {
    await this.queue;
    await this.handle.close();
    await rm(this.lock, { force: true });
  }
}
