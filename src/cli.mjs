import { parseArgs } from 'node:util';
import { SafeError } from './files.mjs';

export function argumentsFor(options) {
  return parseArgs({ options: { ...options, help: { type: 'boolean', short: 'h' } }, allowPositionals: false }).values;
}

export async function operatorCommand(work) {
  try { await work(); }
  catch (error) {
    const message = error instanceof SafeError ? error.message : 'Command failed. Check the selected paths, permissions and options.';
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}

export function required(value, name) {
  if (!value) throw new SafeError('CONFIG', `Missing --${name}; use --help for an example`);
  return value;
}
