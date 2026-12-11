import { createPublicKey, verify } from 'node:crypto';
import { execFile } from 'node:child_process';
import { SafeError } from './files.mjs';
import { vaultUrl } from './vault-client.mjs';

const unauthorized = () => new SafeError('UNAUTHORIZED', 'Unauthorized', 401);

// The command's output is a credential, never a log or a tool result. No shell,
// issuer, JWKS URL or executable supplied by an incoming request is accepted.
export function devinToken(audience, run = execFile) {
  return new Promise((done, reject) => {
    run('devin-oidc', ['token', '--audience', audience, '--subject-keys', 'org_id requesting_user_id'], { timeout: 10_000, maxBuffer: 32 * 1024 }, (error, stdout) => {
      const token = String(stdout ?? '').trim();
      if (error || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) {
        reject(new SafeError('IDENTITY_UNAVAILABLE', 'Devin workload identity is unavailable. Check the OIDC blueprint setup; no fallback login or token is attempted.'));
      } else done(token);
    });
  });
}

export function identityVerifier({ issuer = 'https://app.devin.ai', audience, orgId, userId, fetch: fetcher = globalThis.fetch, now = Date.now }) {
  issuer = vaultUrl(issuer);
  if (!issuer.startsWith('https:') || !audience || !orgId || !userId) throw new SafeError('CONFIG', 'OIDC requires an HTTPS issuer, audience, organization ID and requesting user ID');
  let cached;
  let pending;
  async function keys() {
    if (cached && cached.until > now()) return cached.keys;
    pending ??= (async () => {
      const response = await fetcher(`${issuer}/.well-known/jwks.json`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw unauthorized();
      const text = await response.text();
      if (text.length > 128 * 1024) throw unauthorized();
      const value = JSON.parse(text);
      if (!Array.isArray(value.keys) || value.keys.length > 100) throw unauthorized();
      cached = { keys: value.keys, until: now() + 300_000 };
      return cached.keys;
    })().finally(() => { pending = null; });
    return pending;
  }
  return async (token) => {
    try {
      if (typeof token !== 'string' || token.length > 24 * 1024) throw unauthorized();
      const parts = token.split('.');
      if (parts.length !== 3 || parts.some((part) => !/^[\w-]+$/.test(part))) throw unauthorized();
      const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      if (!['RS256', 'ES256'].includes(header.alg) || typeof header.kid !== 'string' || header.crit || header.b64 === false) throw unauthorized();
      const candidates = (await keys()).filter((key) => key.kid === header.kid && (!key.use || key.use === 'sig')
        && (!key.alg || key.alg === header.alg) && (!key.key_ops || key.key_ops.includes('verify'))
        && (header.alg === 'RS256' ? key.kty === 'RSA' : key.kty === 'EC' && key.crv === 'P-256'));
      if (candidates.length !== 1) throw unauthorized();
      const key = createPublicKey({ key: candidates[0], format: 'jwk' });
      const valid = verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`),
        header.alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key, Buffer.from(parts[2], 'base64url'));
      const seconds = Math.floor(now() / 1000);
      const audienceMatches = claims.aud === audience || (Array.isArray(claims.aud) && claims.aud.includes(audience));
      if (!valid || claims.iss !== issuer || !audienceMatches || claims.org_id !== orgId
        || claims.requesting_user_id !== userId || typeof claims.devin_id !== 'string' || !claims.devin_id
        || !Number.isFinite(claims.exp) || claims.exp <= seconds
        || !Number.isFinite(claims.iat) || claims.iat > seconds + 30 || claims.exp <= claims.iat
        || (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > seconds + 30))) throw unauthorized();
      return true;
    } catch { throw unauthorized(); }
  };
}
