import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup, credentials, token, adminToken, key } from '../support/testing.mjs';
import { VaultStore } from '../src/vault-store.mjs';
import { VaultClient, vaultUrl, CredentialSession } from '../src/vault-client.mjs';
import { validateCredentials, readCredentials } from '../src/files.mjs';

test('vault stores credentials encrypted and reuses them after a process restart', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'vault-persist-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let store = await VaultStore.open({ directory: root, key });
  await store.transact('import', { credentials: credentials() });
  const disk = await readFile(join(root, 'vault.enc.json'), 'utf8');
  assert.ok(!disk.includes('test-refresh-secret'));
  assert.equal((await stat(join(root, 'vault.enc.json'))).mode & 0o777, 0o600);
  await assert.rejects(VaultStore.open({ directory: root, key }), /locked/);
  await store.close();
  await assert.rejects(VaultStore.open({ directory: root, key: '2b'.repeat(32) }), /decrypt/);
  store = await VaultStore.open({ directory: root, key });
  t.after(() => store.close());
  const lease = await store.transact('acquire');
  assert.deepEqual(lease.credentials, credentials());
});

test('HTTP routes separate worker and admin authority and reject credential replacement races', async (t) => {
  const { url, client, admin, fetcher } = await setup(t);
  const unauthorized = await fetcher(`${url}/v1/status`);
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get('cache-control'), 'no-store');
  assert.equal((await client.request('/v1/status')).configured, false);
  await assert.rejects(client.request('/v1/credentials', { credentials: credentials() }, 'PUT'), { code: 'UNAUTHORIZED' });
  await admin.request('/v1/credentials', { credentials: credentials() }, 'PUT');
  await assert.rejects(admin.request('/v1/credentials', { credentials: credentials() }, 'PUT'), { code: 'REVISION_CONFLICT' });
  const lease = await client.request('/v1/lease', {});
  await assert.rejects(client.request('/v1/lease', {}), { code: 'BUSY' });
  await assert.rejects(client.request('/v1/heartbeat', { lease_id: lease.lease_id, revision: 999 }), { code: 'REVISION_CONFLICT' });
  await assert.rejects(admin.request('/v1/credentials', { credentials: credentials(), expected_revision: 1 }, 'PUT'), { code: 'BUSY' });
  const next = credentials();
  next.tokens.refresh_token = 'new-refresh-secret';
  const beat = await client.request('/v1/heartbeat', { ...lease, credentials: next });
  assert.equal(beat.revision, 2);
  await client.request('/v1/release', { lease_id: lease.lease_id, revision: 2, credentials: next });
  const second = await client.request('/v1/lease', {});
  assert.equal(second.credentials.tokens.refresh_token, 'new-refresh-secret');
  await client.request('/v1/release', second);
  const wrongAdmin = new VaultClient(url, token, { fetch: fetcher });
  await assert.rejects(wrongAdmin.request('/v1/recover', { confirm_previous_worker_stopped: true }), { code: 'UNAUTHORIZED' });
});

test('expired lease is quarantined across restart until old worker releases or operator confirms recovery', async (t) => {
  let now = 1000;
  const { store, client, admin } = await setup(t, { ttlMs: 100, now: () => now });
  await store.transact('import', { credentials: credentials() });
  const lease = await client.request('/v1/lease', {});
  now += 101;
  assert.equal((await client.request('/v1/status')).recovery_required, true);
  await assert.rejects(client.request('/v1/lease', {}), { code: 'RECOVERY_REQUIRED' });
  await assert.rejects(client.request('/v1/heartbeat', lease), { code: 'LEASE_EXPIRED' });
  await assert.rejects(admin.request('/v1/recover', {}));
  // Old owner can still save its last rotation and safely clear a quarantine.
  await client.request('/v1/release', lease);
  const next = await client.request('/v1/lease', {});
  assert.notEqual(next.lease_id, lease.lease_id);
  await admin.request('/v1/recover', { confirm_previous_worker_stopped: true });
  await assert.rejects(client.request('/v1/release', next), { code: 'LEASE_LOST' });
});

test('private endpoints reject malformed and oversized JSON without returning credentials', async (t) => {
  const { url, fetcher } = await setup(t);
  for (const [body, expected] of [['{', 400], ['[]', 400], ['x'.repeat(200 * 1024), 413]]) {
    const response = await fetcher(`${url}/v1/lease`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body });
    assert.equal(response.status, expected);
    assert.ok(!(await response.text()).includes(token));
  }
  const response = await fetcher(`${url}/v1/credentials`, {
    method: 'PUT', headers: { Authorization: `Bearer ${adminToken}` }, body: JSON.stringify({ credentials: { OPENAI_API_KEY: 'secret' } }),
  });
  assert.equal(response.status, 400);
  assert.ok(!(await response.text()).includes('secret'));
});

test('transport requires HTTPS off loopback and rejects API-key auth caches', () => {
  for (const url of ['http://remote.example', 'https://u:p@example.com', 'https://example.com/?token=abc', 'https://example.com/v1']) assert.throws(() => vaultUrl(url));
  assert.equal(vaultUrl('https://example.com/'), 'https://example.com');
  assert.throws(() => validateCredentials({ OPENAI_API_KEY: 'sk-test' }));
  assert.doesNotThrow(() => validateCredentials(credentials()));
});

test('late release cleanup cannot delete credentials acquired by another MCP on the same machine', async (t) => {
  const { root, store, client } = await setup(t);
  await store.transact('import', { credentials: credentials() });
  const home = join(root, 'shared-home');
  const original = client.request.bind(client);
  const second = new CredentialSession({ request: original }, home);
  let intercepted = false;
  client.request = async (path, ...rest) => {
    const result = await original(path, ...rest);
    if (path === '/v1/release' && !intercepted) {
      intercepted = true;
      await second.acquire();
    }
    return result;
  };
  const first = new CredentialSession(client, home);
  await first.acquire();
  await first.release();
  assert.deepEqual(await readCredentials(join(home, 'auth.json')), credentials());
  await second.release();
});

test('malformed private caches never include credential fragments in diagnostic errors', async (t) => {
  const { root } = await setup(t);
  const path = join(root, 'bad-auth.json');
  await writeFile(path, '{"refresh_token":"private-fragment"');
  await assert.rejects(readCredentials(path), (error) => !error.message.includes('private-fragment'));
});
