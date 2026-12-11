import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { SafeError } from './files.mjs';

const digest = (value) => createHash('sha256').update(value).digest();
export function createVaultServer(store, { token, adminToken, verifyIdentity }) {
  if (typeof token !== 'string' || token.length < 32 || typeof adminToken !== 'string'
    || adminToken.length < 32 || token === adminToken) throw new Error('Use distinct random worker and admin tokens (32+ characters)');
  const routes = new Map([
    ['GET /v1/status', ['status', false]], ['POST /v1/lease', ['acquire', false]],
    ['POST /v1/heartbeat', ['heartbeat', false]], ['POST /v1/release', ['release', false]],
    ['PUT /v1/credentials', ['import', true]], ['POST /v1/recover', ['recover', true]],
  ]);
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'application/json');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      const route = routes.get(`${request.method} ${request.url}`);
      const expected = route?.[1] ? adminToken : token;
      const authorization = request.headers.authorization ?? '';
      let authorized = timingSafeEqual(digest(authorization), digest(`Bearer ${expected}`));
      let identityImport = false;
      // Only the pinned personal Cloud identity can bootstrap its account.
      // Recovery and replacement remain operator-only, even for that identity.
      if (!authorized && verifyIdentity && ((route && !route[1]) || route?.[0] === 'import')) {
        authorized = await verifyIdentity(authorization.startsWith('Bearer ') ? authorization.slice(7) : '');
        identityImport = route?.[0] === 'import';
      }
      if (!authorized) {
        throw new SafeError('UNAUTHORIZED', 'Unauthorized', 401);
      }
      if (!route) throw new SafeError('NOT_FOUND', 'Not found', 404);
      let size = 0;
      const chunks = [];
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 192 * 1024) throw new SafeError('BODY_TOO_LARGE', 'Request body too large', 413);
        chunks.push(chunk);
      }
      let body = {};
      try { if (size) body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { throw new SafeError('INVALID_JSON', 'Invalid JSON'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SafeError('INVALID_JSON', 'Expected an object');
      const result = await store.transact(identityImport ? 'initialize' : route[0], body);
      response.writeHead(200).end(JSON.stringify(result));
    } catch (error) {
      const safe = error instanceof SafeError;
      response.writeHead(safe ? error.status : 500).end(JSON.stringify({
        error: { code: safe ? error.code : 'INTERNAL_ERROR', message: safe ? error.message : 'Vault operation failed' },
      }));
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.maxHeadersCount = 30;
  return server;
}
