#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { JobManager } from '../src/jobs.mjs';
import { TOOLS, callTool } from '../src/protocol.mjs';
import { SafeError } from '../src/files.mjs';
import { ONBOARDING_INSTRUCTIONS, onboardingFailure } from '../src/onboarding-status.mjs';

const manager = new JobManager();
const metadata = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const versions = ['2025-06-18', '2025-03-26', '2024-11-05'];
let initialized = false;
let negotiatedVersion;
let stopping = false;
const pending = new Set();
const send = (message) => { if (!process.stdout.destroyed) process.stdout.write(`${JSON.stringify(message)}\n`); };
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

async function dispatch(message) {
  if (message.jsonrpc !== '2.0' || typeof message.method !== 'string'
    || (message.id !== undefined && typeof message.id !== 'string' && typeof message.id !== 'number')) {
    fail(null, -32600, 'Invalid request'); return;
  }
  if (message.id === undefined) return;
  if (message.method === 'initialize') {
    initialized = true;
    negotiatedVersion = versions.includes(message.params?.protocolVersion) ? message.params.protocolVersion : versions[0];
    send({ jsonrpc: '2.0', id: message.id, result: {
      protocolVersion: negotiatedVersion,
      capabilities: { tools: {} }, serverInfo: { name: metadata.name, version: metadata.version },
      instructions: ONBOARDING_INSTRUCTIONS,
    } });
    return;
  }
  if (!initialized) { fail(message.id, -32002, 'Initialize first'); return; }
  if (message.method === 'ping') { send({ jsonrpc: '2.0', id: message.id, result: {} }); return; }
  if (message.method === 'tools/list') { send({ jsonrpc: '2.0', id: message.id, result: { tools: TOOLS } }); return; }
  if (message.method !== 'tools/call') { fail(message.id, -32601, 'Method not found'); return; }
  try {
    const result = await callTool(manager, message.params?.name, message.params?.arguments);
    if (negotiatedVersion === '2025-06-18' && message.params.name === 'codex_auth_status') {
      result.structuredContent = JSON.parse(result.content[0].text);
    }
    send({ jsonrpc: '2.0', id: message.id, result });
  } catch (error) {
    const diagnostic = onboardingFailure(error, { authCheck: message.params?.name === 'codex_auth_status' });
    const payload = diagnostic ?? {
      error: error instanceof SafeError ? error.code : 'INTERNAL_ERROR',
      message: error instanceof SafeError ? error.message : 'Operation failed; check configuration and session machine access',
    };
    send({ jsonrpc: '2.0', id: message.id, result: {
      isError: true, content: [{ type: 'text', text: JSON.stringify(payload) }],
      ...(diagnostic && negotiatedVersion === '2025-06-18' ? { structuredContent: diagnostic } : {}),
    } });
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  if (stopping) return;
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (line.length > 256 * 1024) { fail(null, -32600, 'Request too large'); continue; }
    let message;
    try { message = JSON.parse(line); } catch { fail(null, -32700, 'Parse error'); continue; }
    if (!message || typeof message !== 'object' || Array.isArray(message)) { fail(null, -32600, 'Invalid request'); continue; }
    const work = dispatch(message).catch(() => fail(message.id ?? null, -32603, 'Internal error'));
    pending.add(work);
    work.finally(() => pending.delete(work));
  }
  if (buffer.length > 256 * 1024) { buffer = ''; fail(null, -32600, 'Request too large'); }
});

async function shutdown() {
  if (stopping) return;
  stopping = true;
  process.stdin.pause();
  manager.closing = true;
  // Stop work before waiting for polling tool calls; a 45s poll must not delay
  // SIGTERM cleanup beyond the host's shutdown grace period.
  await manager.close();
  await Promise.allSettled([...pending]);
  process.stdin.destroy();
  process.exitCode = 0;
}
process.stdin.on('end', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
