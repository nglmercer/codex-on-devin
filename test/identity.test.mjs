import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { identityVerifier, devinToken } from '../src/devin-identity.mjs';
import { createVaultServer } from '../src/vault-http.mjs';
import { VaultClient } from '../src/vault-client.mjs';
import { workerClient } from '../src/connection.mjs';
import { setup, credentials, token, adminToken, handlerFetch } from '../support/testing.mjs';

const now = 1_800_000_000_000;
const identity = { issuer: 'https://app.devin.ai', audience: 'https://vault.example.com', orgId: 'org-test', userId: 'user-test', now: () => now };
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwks = { keys: [
  { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa', alg: 'RS256', use: 'sig' },
  { ...ec.publicKey.export({ format: 'jwk' }), kid: 'ec', alg: 'ES256', use: 'sig' },
] };
function signed(changes = {}, headerChanges = {}, pair = rsa) {
  const header = { alg: pair === rsa ? 'RS256' : 'ES256', kid: pair === rsa ? 'rsa' : 'ec', ...headerChanges };
  const claims = { iss: identity.issuer, aud: identity.audience, org_id: identity.orgId,
    requesting_user_id: identity.userId, devin_id: 'session-test', iat: now / 1000 - 10, exp: now / 1000 + 120, ...changes };
  const parts = [header, claims].map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'));
  const key = pair === rsa ? pair.privateKey : { key: pair.privateKey, dsaEncoding: 'ieee-p1363' };
  return `${parts.join('.')}.${sign('sha256', Buffer.from(parts.join('.')), key).toString('base64url')}`;
}
const verifier = (extra = {}) => identityVerifier({ ...identity, fetch: async (url) => {
  assert.equal(url, 'https://app.devin.ai/.well-known/jwks.json');
  return Response.json(jwks);
}, ...extra });

test('workload identity verifies signatures and pins issuer, audience, organization and requesting user', async () => {
  const verify = verifier();
  assert.equal(await verify(signed()), true);
  assert.equal(await verify(signed({}, {}, ec)), true);
  assert.equal(await verify(signed({ aud: [identity.audience] })), true);
  for (const change of [{ iss: 'https://attacker.example' }, { aud: 'other-api' }, { aud: ['other-api'] },
    { org_id: 'other-org' }, { requesting_user_id: 'other-user' }, { requesting_user_id: undefined },
    { exp: now / 1000 }, { exp: undefined }, { iat: now / 1000 + 60 }, { nbf: now / 1000 + 60 }, { devin_id: undefined }]) {
    await assert.rejects(verify(signed(change)), { code: 'UNAUTHORIZED' });
  }
  for (const header of [{ alg: 'none' }, { alg: 'HS256' }, { kid: 'unknown' }, { crit: ['bad'] }, { b64: false }]) {
    await assert.rejects(verify(signed({}, header)), { code: 'UNAUTHORIZED' });
  }
  const bad = signed().split('.');
  bad[1] = Buffer.from('{"forged":true}').toString('base64url');
  await assert.rejects(verify(bad.join('.')), { code: 'UNAUTHORIZED' });
  assert.throws(() => identityVerifier({ ...identity, orgId: '' }));
});

test('JWKS failures and expired cache fail closed without fetching token-supplied URLs', async () => {
  let requests = 0;
  let clock = now;
  const verify = verifier({ now: () => clock, fetch: async () => {
    requests++;
    if (requests > 1) throw new Error('private-provider-details');
    return Response.json(jwks);
  } });
  await verify(signed());
  await verify(signed());
  assert.equal(requests, 1);
  clock += 300_001;
  await assert.rejects(verify(signed()), (error) => error.code === 'UNAUTHORIZED' && !error.message.includes('private-provider-details'));
  await assert.rejects(verifier({ fetch: async () => Response.json({ keys: [...jwks.keys, jwks.keys[0]] }) })(signed()), { code: 'UNAUTHORIZED' });
});

test('personal Cloud identity bootstraps once, shares leases with local workers and cannot replace or recover accounts', async (t) => {
  const ctx = await setup(t);
  const server = createVaultServer(ctx.store, { token, adminToken, verifyIdentity: verifier() });
  const fetcher = handlerFetch(server);
  let requests = 0;
  const cloud = new VaultClient(ctx.url, async () => { requests++; return signed(); }, { fetch: fetcher });
  const initializations = await Promise.allSettled([
    cloud.request('/v1/credentials', { credentials: credentials() }, 'PUT'),
    cloud.request('/v1/credentials', { credentials: credentials(), expected_revision: 1 }, 'PUT'),
  ]);
  assert.equal(initializations.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(initializations.find((result) => result.status === 'rejected').reason.code, 'ALREADY_CONFIGURED');
  await assert.rejects(cloud.request('/v1/credentials', { credentials: credentials(), expected_revision: 1 }, 'PUT'), { code: 'ALREADY_CONFIGURED' });
  const lease = await cloud.request('/v1/lease', {});
  await assert.rejects(ctx.client.request('/v1/lease', {}), { code: 'BUSY' });
  const renewed = credentials();
  renewed.tokens.refresh_token = 'rotated-by-cloud';
  await cloud.request('/v1/release', { ...lease, credentials: renewed });
  const local = await ctx.client.request('/v1/lease', {});
  assert.equal(local.credentials.tokens.refresh_token, 'rotated-by-cloud');
  await assert.rejects(cloud.request('/v1/recover', { confirm_previous_worker_stopped: true }), { code: 'UNAUTHORIZED' });
  await ctx.client.request('/v1/release', local);
  assert.equal(requests, 6);
  const otherUser = new VaultClient(ctx.url, () => Promise.resolve(signed({ requesting_user_id: 'other-user' })), { fetch: fetcher });
  await assert.rejects(otherUser.request('/v1/lease', {}), { code: 'UNAUTHORIZED' });
});

test('OIDC command uses no shell and suppresses subprocess errors/tokens; unknown modes never fall back', async () => {
  const jwt = signed();
  assert.equal(await devinToken(identity.audience, (command, args, options, done) => {
    assert.equal(command, 'devin-oidc');
    assert.deepEqual(args, ['token', '--audience', identity.audience, '--subject-keys', 'org_id requesting_user_id']);
    assert.equal(options.shell, undefined);
    done(null, `${jwt}\n`);
  }), jwt);
  await assert.rejects(devinToken(identity.audience, (_command, _args, _options, done) => done(new Error(jwt), jwt)),
    (error) => error.code === 'IDENTITY_UNAVAILABLE' && !error.message.includes(jwt));
  assert.throws(() => workerClient({ CODEX_VAULT_AUTH: 'unknown', CODEX_VAULT_URL: identity.audience, CODEX_VAULT_TOKEN: token }));
  assert.throws(() => workerClient({ CODEX_VAULT_AUTH: 'devin-oidc', CODEX_VAULT_URL: 'http://127.0.0.1:8787' }));
});
