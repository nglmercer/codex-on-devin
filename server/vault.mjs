#!/usr/bin/env node
import { resolve } from 'node:path';
import { VaultStore } from '../src/vault-store.mjs';
import { createVaultServer } from '../src/vault-http.mjs';

let store;
try {
  store = await VaultStore.open({ directory: resolve(process.env.VAULT_DATA_DIR ?? 'data'), key: process.env.VAULT_ENCRYPTION_KEY });
  const server = createVaultServer(store, { token: process.env.VAULT_TOKEN, adminToken: process.env.VAULT_ADMIN_TOKEN });
  const port = Number(process.env.PORT ?? 8787);
  await new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(port, process.env.VAULT_HOST ?? '127.0.0.1', done);
  });
  process.stderr.write(`Credential vault listening on port ${port}\n`);
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    await new Promise((done) => server.close(done));
    await store.close();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
} catch {
  await store?.close().catch(() => {});
  process.stderr.write('Cannot start vault. Check private data directory, encryption key, distinct tokens, port, and writer.lock.\n');
  process.exitCode = 1;
}
