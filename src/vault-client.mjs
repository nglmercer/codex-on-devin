import { rm } from 'node:fs/promises';
import { SafeError, validateCredentials, readCredentials, atomicWrite, privateDir } from './files.mjs';
import { join } from 'node:path';

export function vaultUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new SafeError('CONFIG', 'Set CODEX_VAULT_URL to the private vault HTTPS origin'); }
  if (url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new SafeError('CONFIG', 'Vault URL must be an HTTPS origin (HTTP allowed only on loopback)');
  }
  return url.origin;
}

export class VaultClient {
  constructor(url, token, { fetch: fetcher = globalThis.fetch } = {}) {
    this.url = vaultUrl(url);
    if (typeof token !== 'function' && (typeof token !== 'string' || token.length < 32)) throw new SafeError('CONFIG', 'Set CODEX_VAULT_TOKEN in the personal plugin connection');
    this.token = token;
    this.fetch = fetcher;
  }
  async request(path, body, method = body ? 'POST' : 'GET') {
    const token = typeof this.token === 'function' ? await this.token() : this.token;
    let response;
    try {
      response = await this.fetch(`${this.url}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch { throw new SafeError('VAULT_UNREACHABLE', 'Cannot reach the credential vault'); }
    // The proxy may return HTML. Interpret authentication/service status
    // before parsing the body, and never echo any upstream content.
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {});
      throw new SafeError('UNAUTHORIZED', 'The vault or its HTTPS proxy rejected this worker’s access.');
    }
    if (response.status >= 500) {
      await response.body?.cancel().catch(() => {});
      throw new SafeError('VAULT_ERROR', 'The vault or its HTTPS proxy could not serve the request.');
    }
    let value;
    try { value = JSON.parse(await response.text()); }
    catch { throw new SafeError('VAULT_RESPONSE', 'Invalid vault response'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new SafeError('VAULT_RESPONSE', 'Invalid vault response');
    }
    if (!response.ok) {
      const allowed = ['BUSY', 'NOT_CONFIGURED', 'ALREADY_CONFIGURED', 'RECOVERY_REQUIRED', 'LEASE_LOST', 'LEASE_EXPIRED', 'REVISION_CONFLICT'];
      const code = allowed.includes(value.error?.code) ? value.error.code : 'VAULT_ERROR';
      const messages = {
        BUSY: 'Another session is using this account. Retry after its job finishes.',
        NOT_CONFIGURED: 'Run npm run setup on your trusted computer first.',
        ALREADY_CONFIGURED: 'An account is already configured. Use the operator procedure to reconnect it.',
        RECOVERY_REQUIRED: 'Stop the previous worker, then recover the vault using the operator instructions.',
      };
      throw new SafeError(code, messages[code] ?? 'Credential synchronization failed; this job must stop');
    }
    return value;
  }
}

export class CredentialSession {
  constructor(client, home, onCredentials = () => {}) {
    Object.assign(this, { client, home, onCredentials });
    this.queue = Promise.resolve();
  }
  async acquire() {
    const lease = await this.client.request('/v1/lease', {});
    this.lease = lease;
    try {
      validateCredentials(lease.credentials);
      await privateDir(this.home);
      await atomicWrite(join(this.home, 'auth.json'), JSON.stringify(lease.credentials));
      this.onCredentials(lease.credentials);
    } catch (error) {
      // No CLI has started yet, so the original lease payload is authoritative.
      await this.client.request('/v1/release', {
        lease_id: lease.lease_id, revision: lease.revision, credentials: lease.credentials,
      }).catch(() => {});
      this.lease = null;
      throw error;
    }
    return lease;
  }
  synchronize(release = false) {
    const action = this.queue.then(async () => {
      if (!this.lease) return;
      const credentials = await readCredentials(this.recoveryFile ?? join(this.home, 'auth.json'));
      this.onCredentials(credentials);
      if (release && !this.recoveryFile) {
        // Remove the shared auth path BEFORE the vault unlocks. A second MCP
        // process on this VM may acquire the account immediately after release.
        // Keep a lease-specific recovery copy if the response is lost.
        const recovery = join(this.home, 'recovery');
        await privateDir(recovery);
        this.recoveryFile = join(recovery, `${this.lease.lease_id}.json`);
        await atomicWrite(this.recoveryFile, JSON.stringify(credentials));
        await rm(join(this.home, 'auth.json'), { force: true });
      }
      const result = await this.client.request(release ? '/v1/release' : '/v1/heartbeat', {
        lease_id: this.lease.lease_id, revision: this.lease.revision, credentials,
      });
      this.lease.revision = result.revision;
      if (release) {
        this.lease = null;
        await rm(this.recoveryFile, { force: true }).catch(() => {
          this.cleanupWarning = 'Private recovery cache could not be removed';
        });
        this.recoveryFile = null;
      }
    });
    this.queue = action.catch(() => {});
    return action;
  }
  release() { return this.synchronize(true); }
}
