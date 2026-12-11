import { spawn } from 'node:child_process';
import { realpath, stat, readFile } from 'node:fs/promises';
import { resolve, join, relative, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { SafeError, privateDir, atomicWrite } from './files.mjs';
import { CredentialSession } from './vault-client.mjs';
import { workerClient } from './connection.mjs';
import { codexCommand } from './codex-command.mjs';
import { onboardingStatus } from './onboarding-status.mjs';
import { preparedCloudEnvironment, preparedSessionMode } from './deployment.mjs';
import { sessionHome, sessionStatus, SessionCredentials } from './session-auth.mjs';

export { CODEX_PACKAGE } from './codex-command.mjs';
const LIMIT = 32_000;
const ACTIVE = new Set(['running', 'stopping', 'syncing']);

export function childEnvironment(env, home) {
  const clean = { ...env };
  for (const key of Object.keys(clean)) {
    if (/^(OPENAI_|CODEX_|VAULT_)/.test(key) && key !== 'CODEX_CA_CERTIFICATE') delete clean[key];
  }
  clean.CODEX_HOME = home;
  return clean;
}

export function buildArgs({ cwd, prompt, model, sandbox, threadId }) {
  const args = [
    '--no-daemon', '-a', 'never', '-s', sandbox, '-C', cwd,
    '-c', 'forced_login_method="chatgpt"', '-c', 'cli_auth_credentials_store="file"',
    'exec',
  ];
  if (threadId) args.push('resume', threadId);
  args.push('--json', '--ignore-user-config', '--skip-git-repo-check');
  if (model) args.push('--model', model);
  // Prompt goes through stdin, not a shell or the process argument list.
  args.push('-');
  return args;
}

export class JobManager {
  constructor({ env = process.env, command, home, client, heartbeatMs, killMs = 3000, spawnProcess = spawn, signalProcess = process.kill } = {}) {
    this.env = env;
    this.command = command ?? codexCommand(env);
    this.home = resolve(home ?? env.CODEX_PLUGIN_HOME ?? join(homedir(), '.codex-on-devin'));
    this.client = client;
    this.heartbeatMs = heartbeatMs;
    this.killMs = killMs;
    this.spawnProcess = spawnProcess;
    this.signalProcess = signalProcess;
    this.jobs = new Map();
    this.starting = false;
    this.closing = false;
    this.secrets = new Set([env.CODEX_VAULT_TOKEN, env.VAULT_ADMIN_TOKEN].filter(Boolean));
  }

  vault() {
    return this.client ??= workerClient(this.env);
  }

  remember(auth) {
    for (const token of Object.values(auth.tokens ?? {})) {
      if (typeof token === 'string' && token.length > 8) this.secrets.add(token);
    }
  }

  redact(value) {
    let text = String(value ?? '');
    for (const secret of this.secrets) text = text.split(secret).join('[redacted]');
    return text.replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g, '[redacted]')
      .replace(/\bsk-[A-Za-z0-9_-]+/g, '[redacted]').slice(-LIMIT);
  }

  async authStatus() {
    const status = preparedSessionMode() ? await sessionStatus(this.home)
      : onboardingStatus(await this.vault().request('/v1/status'), { preparedCloud: Boolean(preparedCloudEnvironment()) });
    return {
      ...status,
      billing: 'chatgpt',
      note: 'A completed Codex turn verifies model access; subscription limits and revocation still apply.',
    };
  }

  async start(input, previous) {
    if (this.closing) throw new SafeError('SHUTTING_DOWN', 'Server is stopping');
    if (this.starting || [...this.jobs.values()].some((job) => ACTIVE.has(job.status))) {
      throw new SafeError('BUSY', 'This worker already has an active Codex job');
    }
    this.starting = true;
    let finishStart;
    this.startDone = new Promise((done) => { finishStart = done; });
    let session;
    try {
      const cwd = await realpath(previous?.cwd ?? input.cwd);
      if (!(await stat(cwd)).isDirectory()) throw new SafeError('CWD', 'cwd must be a directory');
      if (this.env.CODEX_WORKSPACE_ROOT) {
        const root = await realpath(this.env.CODEX_WORKSPACE_ROOT);
        const path = relative(root, cwd);
        if (path === '..' || path.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(path)) {
          throw new SafeError('CWD', 'cwd must be inside CODEX_WORKSPACE_ROOT');
        }
      }
      if (previous && ACTIVE.has(previous.status)) throw new SafeError('BUSY', 'Wait for the original job to stop before resuming');
      if (previous && !previous.threadId) throw new SafeError('NO_THREAD', 'Original job did not create a Codex thread');
      await privateDir(this.home);
      const singleVm = preparedSessionMode();
      const codeHome = singleVm ? sessionHome(this.home) : join(this.home, 'codex');
      session = singleVm ? new SessionCredentials(this.home, (auth) => this.remember(auth))
        : new CredentialSession(this.vault(), codeHome, (auth) => this.remember(auth));
      const lease = await session.acquire();
      const sandbox = previous?.sandbox ?? input.sandbox ?? 'workspace-write';
      const model = input.model ?? previous?.model;
      const job = {
        id: randomUUID(), cwd, sandbox, model, status: 'running', startedAt: Date.now(),
        message: '', usage: undefined, threadId: previous?.threadId, session, completed: false, singleVm,
      };
      const args = buildArgs({ ...input, cwd, sandbox, model, threadId: previous?.threadId });
      const child = this.spawnProcess(this.command.command, [...this.command.prefix, ...args], {
        cwd, env: childEnvironment(this.env, codeHome), detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      job.child = child;
      this.jobs.set(job.id, job);
      for (const old of [...this.jobs.values()].filter((item) => !ACTIVE.has(item.status)).slice(0, Math.max(0, this.jobs.size - 40))) {
        this.jobs.delete(old.id);
      }
      let stdout = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
        let index;
        while ((index = stdout.indexOf('\n')) !== -1) {
          const line = stdout.slice(0, index);
          stdout = stdout.slice(index + 1);
          if (line.length > 256 * 1024) { this.stop(job, 'OUTPUT_LIMIT', 'Codex emitted an oversized event'); return; }
          this.event(job, line);
        }
        if (stdout.length > 256 * 1024) this.stop(job, 'OUTPUT_LIMIT', 'Codex emitted an oversized event');
      });
      // Consume stderr without retaining arbitrary logs or credential diagnostics.
      child.stderr.resume();
      child.stdin.on('error', () => {});
      child.stdin.end(input.prompt);
      let resolveDone;
      job.done = new Promise((done) => { resolveDone = done; });
      let spawnFailed = false;
      child.on('error', () => { spawnFailed = true; job.error = { code: 'SPAWN', message: 'Cannot launch Codex. Check Node, npx, network access or CODEX_BINARY.' }; });
      const intervalMs = this.heartbeatMs ?? Math.min(20_000, Math.floor(lease.ttl_ms / 3));
      let pendingHeartbeat = false;
      if (!singleVm) job.heartbeat = setInterval(async () => {
        if (pendingHeartbeat || job.status === 'syncing') return;
        pendingHeartbeat = true;
        try { await session.synchronize(); }
        catch { this.stop(job, 'AUTH_SYNC', 'Credential synchronization failed; job stopped to protect account state'); }
        finally { pendingHeartbeat = false; }
      }, intervalMs);
      job.timeout = setTimeout(() => this.stop(job, 'TIMEOUT', 'Job reached its time limit'), (input.timeout_seconds ?? 1800) * 1000);
      child.on('close', async (code) => {
        if (stdout.trim()) this.event(job, stdout);
        clearInterval(job.heartbeat);
        clearTimeout(job.timeout);
        clearTimeout(job.killTimer);
        const wasStopping = job.status === 'stopping';
        if (wasStopping) this.signal(job, 'SIGKILL');
        job.status = 'syncing';
        job.exitCode = code;
        try { await session.release(); job.persistenceWarning = session.cleanupWarning; }
        catch { job.error = { code: 'AUTH_SYNC', message: singleVm
          ? 'Could not verify or release the VM’s local Codex session.'
          : 'Could not save renewed credentials. Private recovery cache retained; stop this worker before vault recovery.' }; }
        if (singleVm) job.message = job.error?.code === 'AUTH_SYNC' ? '' : this.redact(job.message);
        job.status = job.error || spawnFailed || code !== 0 || !job.completed ? 'failed' : 'succeeded';
        if (wasStopping && job.cancelRequested && !job.error) job.status = 'cancelled';
        if (job.status === 'failed' && !job.error) job.error = { code: 'CODEX_FAILED', message: 'Codex ended without a completed turn. Check authentication, model access or usage limits.' };
        job.finishedAt = Date.now();
        // Store sanitized job metadata, never auth or raw command events.
        try {
          await privateDir(join(this.home, 'jobs'));
          await atomicWrite(join(this.home, 'jobs', `${job.id}.json`), JSON.stringify(this.describe(job)));
        } catch { job.persistenceWarning = 'Job metadata could not be saved'; }
        resolveDone();
      });
      return job;
    } catch (error) {
      await session?.release().catch(() => {});
      if (error instanceof SafeError) throw error;
      throw new SafeError('START_FAILED', 'Cannot start the job. Check cwd, private data directory and vault configuration.');
    } finally { this.starting = false; finishStart(); }
  }

  event(job, line) {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event.type === 'thread.started') job.threadId = event.thread_id;
    if (event.type === 'turn.completed') { job.completed = true; job.usage = event.usage; }
    if (event.type === 'turn.failed' || event.type === 'error') {
      job.error = { code: 'CODEX_ERROR', message: job.singleVm ? 'Codex reported an error; check the session login or model allowance.' : this.redact(event.error?.message ?? event.message ?? 'Codex request failed') };
    }
    if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
      const message = job.singleVm ? String(event.item.text ?? '') : this.redact(event.item.text);
      job.message = (job.message + '\n' + message).slice(-LIMIT);
    }
    if (event.type === 'item.started' || event.type === 'item.completed') job.lastActivity = event.item?.type;
  }

  describe(job) {
    return {
      job_id: job.id, status: job.status, thread_id: job.threadId, cwd: job.cwd, model: job.model,
      sandbox: job.sandbox, elapsed_seconds: Math.round(((job.finishedAt ?? Date.now()) - job.startedAt) / 1000),
      last_activity: job.lastActivity, result: job.singleVm && ACTIVE.has(job.status) ? '' : this.redact(job.message), usage: job.usage,
      error: job.error ? { ...job.error, message: this.redact(job.error.message) } : undefined,
      exit_code: job.exitCode, persistence_warning: job.persistenceWarning,
    };
  }

  async get(id) {
    if (this.jobs.has(id)) return this.jobs.get(id);
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new SafeError('UNKNOWN_JOB', 'Unknown job');
    try {
      const saved = JSON.parse(await readFile(join(this.home, 'jobs', `${id}.json`), 'utf8'));
      const job = {
        id: saved.job_id, cwd: saved.cwd, model: saved.model, sandbox: saved.sandbox,
        threadId: saved.thread_id, status: saved.status, message: saved.result, error: saved.error,
        usage: saved.usage, exitCode: saved.exit_code, done: Promise.resolve(),
        startedAt: Date.now() - (saved.elapsed_seconds ?? 0) * 1000, finishedAt: Date.now(),
      };
      this.jobs.set(id, job);
      return job;
    } catch { throw new SafeError('UNKNOWN_JOB', 'Unknown job; history is available only on the same session machine'); }
  }

  signal(job, signal) {
    if (!job.child?.pid) return;
    try {
      if (process.platform === 'win32') job.child.kill(signal);
      else this.signalProcess(-job.child.pid, signal);
    } catch { /* Already exited. */ }
  }

  stop(job, code, message) {
    if (!['running', 'stopping'].includes(job.status)) return;
    if (code) job.error ??= { code, message };
    else job.cancelRequested = true;
    job.status = 'stopping';
    if (!job.killTimer) job.killTimer = setTimeout(() => this.signal(job, 'SIGKILL'), this.killMs);
    this.signal(job, 'SIGTERM');
  }

  async wait(job, seconds = 0) {
    if (!job.done || seconds === 0) return this.describe(job);
    let timer;
    try { await Promise.race([job.done, new Promise((done) => { timer = setTimeout(done, seconds * 1000); })]); }
    finally { clearTimeout(timer); }
    return this.describe(job);
  }

  async close() {
    this.closing = true;
    if (this.starting) await this.startDone;
    const active = [...this.jobs.values()].filter((job) => ACTIVE.has(job.status));
    for (const job of active) this.stop(job);
    await Promise.all(active.map((job) => job.done));
  }
}
