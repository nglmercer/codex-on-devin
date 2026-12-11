#!/usr/bin/env node
// Test double only. No provider requests and no real credentials.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
const args = process.argv.slice(2);
const authFile = join(process.env.CODEX_HOME, 'auth.json');
const auth = JSON.parse(await readFile(authFile, 'utf8'));
const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : 'test';
let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
const emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
if (process.env.TEST_CAPTURE) {
  await writeFile(process.env.TEST_CAPTURE, JSON.stringify({
    args, prompt, auth, vaultToken: process.env.CODEX_VAULT_TOKEN,
    adminToken: process.env.VAULT_ADMIN_TOKEN, apiKey: process.env.OPENAI_API_KEY,
    accessToken: process.env.CODEX_ACCESS_TOKEN, provider: process.env.OPENAI_BASE_URL,
  }));
}
emit({ type: 'thread.started', thread_id: args.includes('resume') ? args[args.indexOf('resume') + 1] : '00000000-0000-4000-8000-000000000001' });
if (model === 'hang') {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { stdio: 'ignore' });
  emit({ type: 'item.completed', item: { type: 'agent_message', text: `child_pid=${child.pid}` } });
  process.on('SIGTERM', () => process.exit(0));
  setInterval(() => {}, 1000);
} else if (model === 'failure') {
  emit({ type: 'turn.failed', error: { message: `quota_exceeded ${auth.tokens.refresh_token}` } });
  process.exitCode = 1;
} else if (model === 'truncated') {
  emit({ type: 'item.completed', item: { type: 'agent_message', text: 'No completion event' } });
} else {
  auth.tokens.refresh_token += '-rotated';
  auth.tokens.access_token += '-rotated';
  await writeFile(authFile, JSON.stringify(auth));
  emit({ type: 'item.completed', item: { type: 'agent_message', text: `Task complete. ${auth.tokens.refresh_token}` } });
  emit({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } });
}
