import { SafeError } from './files.mjs';

const string = (description, maxLength = 200) => ({ type: 'string', minLength: 1, maxLength, description });
const wait = { type: 'integer', minimum: 0, maximum: 45, description: 'Seconds to wait, at most 45; poll again for long jobs' };
const id = string('Job ID returned by codex_start', 36);
const model = string('Optional model available to your Codex account; omitted uses the CLI default');
export const TOOLS = [
  { name: 'codex_auth_status', description: 'Call first. Returns next_action for the selected vault or VM-only login. request_device_login is true only when that authentication store is available and empty. In VM-only mode an empty store also returns the official verification link and owner-only terminal command, never a code. A connection error is not a request to sign in. Does not start login or verify model access.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'codex_start', description: 'Run the actual Codex CLI on the MCP host, not native Devin GPT. Use only a trusted private runner and workload. Starts a task using your Codex allowance and returns a job ID. One active task per account.',
    inputSchema: { type: 'object', properties: {
      prompt: string('Task instructions', 100_000), cwd: string('Absolute existing project directory', 4096), model,
      sandbox: { type: 'string', enum: ['read-only', 'workspace-write'], description: 'Defaults to workspace-write; approval prompts are disabled' },
      timeout_seconds: { type: 'integer', minimum: 1, maximum: 7200 }, wait_seconds: wait,
    }, required: ['prompt', 'cwd'], additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true } },
  { name: 'codex_get', description: 'Poll progress or retrieve the final result of a Codex job.',
    inputSchema: { type: 'object', properties: { job_id: id, wait_seconds: wait }, required: ['job_id'], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'codex_resume', description: 'Continue a finished job on this machine, preserving its working directory and sandbox. History does not transfer to new Devin machines.',
    inputSchema: { type: 'object', properties: {
      job_id: id, prompt: string('Follow-up task', 100_000), model, wait_seconds: wait,
      timeout_seconds: { type: 'integer', minimum: 1, maximum: 7200 },
    }, required: ['job_id', 'prompt'], additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true } },
  { name: 'codex_cancel', description: 'Cancel a running job, terminate its process group and save rotated credentials.',
    inputSchema: { type: 'object', properties: { job_id: id }, required: ['job_id'], additionalProperties: false }, annotations: { destructiveHint: true } },
];

export function validateInput(schema, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SafeError('INPUT', 'Expected an argument object');
  for (const key of schema.required ?? []) if (!(key in value)) throw new SafeError('INPUT', `Missing argument: ${key}`);
  for (const [key, input] of Object.entries(value)) {
    if (!Object.hasOwn(schema.properties, key)) throw new SafeError('INPUT', `Unknown argument: ${key}`);
    const rule = schema.properties[key];
    if (rule.type === 'string' && (typeof input !== 'string' || !input.trim() || input.length > rule.maxLength)) throw new SafeError('INPUT', `Invalid string: ${key}`);
    if (rule.type === 'integer' && (!Number.isInteger(input) || input < rule.minimum || input > rule.maximum)) throw new SafeError('INPUT', `Invalid integer: ${key}`);
    if (rule.enum && !rule.enum.includes(input)) throw new SafeError('INPUT', `Invalid value: ${key}`);
  }
  if (value.cwd && !value.cwd.startsWith('/')) throw new SafeError('INPUT', 'cwd must be absolute (Linux session machine required)');
  return value;
}

export async function callTool(manager, name, args = {}) {
  const tool = TOOLS.find((entry) => entry.name === name);
  if (!tool) throw new SafeError('UNKNOWN_TOOL', 'Unknown tool');
  validateInput(tool.inputSchema, args);
  let result;
  if (name === 'codex_auth_status') result = await manager.authStatus();
  if (name === 'codex_start') result = await manager.wait(await manager.start(args), args.wait_seconds ?? 0);
  if (name === 'codex_get') result = await manager.wait(await manager.get(args.job_id), args.wait_seconds ?? 0);
  if (name === 'codex_resume') result = await manager.wait(await manager.start(args, await manager.get(args.job_id)), args.wait_seconds ?? 0);
  if (name === 'codex_cancel') {
    const job = await manager.get(args.job_id);
    manager.stop(job);
    result = await manager.wait(job, 15);
  }
  return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: result.status === 'failed' };
}
