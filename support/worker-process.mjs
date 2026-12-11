import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Deterministic process boundary double. Real spawn/group termination is covered
// separately by opt-in integration tests; these tests need no sockets or account.
export function workerRuntime() {
  let sequence = 10_000;
  const children = new Map();
  const signals = [];
  function spawnProcess(command, args, options) {
    const child = new EventEmitter();
    child.pid = sequence++;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    children.set(child.pid, child);
    let prompt = '';
    child.stdin.on('data', (chunk) => { prompt += chunk; });
    child.stdin.on('finish', () => queueMicrotask(async () => {
      const emit = (event) => { if (!child.closed) child.stdout.write(`${JSON.stringify(event)}\n`); };
      const finish = (code) => {
        if (child.closed) return;
        child.closed = true;
        child.stdout.end(); child.stderr.end();
        child.emit('close', code);
      };
      child.finish = finish;
      if (command.endsWith('missing-codex')) {
        child.emit('error', new Error('ENOENT'));
        finish(-2); return;
      }
      try {
        const file = join(options.env.CODEX_HOME, 'auth.json');
        const auth = JSON.parse(await readFile(file, 'utf8'));
        const model = args[args.indexOf('--model') + 1];
        if (options.env.TEST_CAPTURE) await writeFile(options.env.TEST_CAPTURE, JSON.stringify({
          args, prompt, auth, vaultToken: options.env.CODEX_VAULT_TOKEN,
          adminToken: options.env.VAULT_ADMIN_TOKEN, apiKey: options.env.OPENAI_API_KEY,
          accessToken: options.env.CODEX_ACCESS_TOKEN, provider: options.env.OPENAI_BASE_URL,
        }));
        if (child.closed) return;
        emit({ type: 'thread.started', thread_id: args.includes('resume') ? args[args.indexOf('resume') + 1] : '00000000-0000-4000-8000-000000000001' });
        if (model === 'hang') { emit({ type: 'item.completed', item: { type: 'agent_message', text: `child_pid=${child.pid}` } }); return; }
        if (model === 'failure') {
          emit({ type: 'turn.failed', error: { message: `quota_exceeded ${auth.tokens.refresh_token}` } });
          finish(1); return;
        }
        if (model !== 'truncated') {
          auth.tokens.refresh_token += '-rotated'; auth.tokens.access_token += '-rotated';
          await writeFile(file, JSON.stringify(auth));
          emit({ type: 'item.completed', item: { type: 'agent_message', text: `Task complete. ${auth.tokens.refresh_token}` } });
          emit({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } });
        }
        finish(0);
      } catch (error) { child.emit('error', error); finish(1); }
    }));
    return child;
  }
  function signalProcess(pid, signal) {
    signals.push({ pid, signal });
    const child = children.get(Math.abs(pid));
    child?.finish?.(0);
  }
  return { spawnProcess, signalProcess, signals };
}
