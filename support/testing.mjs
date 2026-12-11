import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { VaultStore } from '../src/vault-store.mjs';
import { createVaultServer } from '../src/vault-http.mjs';
import { VaultClient } from '../src/vault-client.mjs';
export const credentials = () => ({
  auth_mode: 'chatgpt', OPENAI_API_KEY: null,
  tokens: { access_token: 'test-access-secret', refresh_token: 'test-refresh-secret', id_token: 'test-id-token-secret' },
  last_refresh: '2026-12-11T00:00:00Z',
});
export const token = 'w'.repeat(40);
export const adminToken = 'a'.repeat(40);
export const key = '1a'.repeat(32);
export const fixture = fileURLToPath(new URL('./fake-codex.mjs', import.meta.url));
// Exercise the real node:http request handler without opening a listening socket.
// The optional network smoke test separately covers a real TCP transport.
export function handlerFetch(server) {
  return (url, options = {}) => new Promise((done, reject) => {
    const request = Readable.from(options.body ? [Buffer.from(options.body)] : []);
    request.method = options.method ?? 'GET';
    request.url = new URL(url).pathname;
    request.headers = Object.fromEntries(new Headers(options.headers));
    request.on('error', reject);
    const headers = new Headers();
    const response = {
      setHeader: (key, value) => headers.set(key, value),
      writeHead(code) { this.code = code; return this; },
      end(body) { done(new Response(body, { status: this.code, headers })); },
    };
    server.emit('request', request, response);
  });
}
export async function setup(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'codex-on-devin-test-'));
  const store = await VaultStore.open({ directory: join(root, 'vault'), key, ...options });
  const server = createVaultServer(store, { token, adminToken });
  const url = 'http://127.0.0.1:8787';
  const fetcher = handlerFetch(server);
  const client = new VaultClient(url, token, { fetch: fetcher });
  const admin = new VaultClient(url, adminToken, { fetch: fetcher });
  t.after(async () => {
    await store.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, store, server, url, client, admin, fetcher };
}
export const delay = (ms) => new Promise((done) => setTimeout(done, ms));
export async function until(predicate, timeout = 5000) {
  const start = Date.now();
  while (!await predicate()) {
    if (Date.now() - start > timeout) throw new Error('Timed out waiting for test state');
    await delay(15);
  }
}
