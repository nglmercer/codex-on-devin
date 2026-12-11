import { SafeError } from './files.mjs';

// Status is not a credential read. Keep the allowlist and next action shared
// by the MCP, doctor, and the noninteractive onboarding check.
export function onboardingStatus(status) {
  if (typeof status?.configured !== 'boolean' || typeof status.busy !== 'boolean'
    || typeof status.recovery_required !== 'boolean' || !Number.isSafeInteger(status.revision) || status.revision < 0) {
    throw new SafeError('VAULT_RESPONSE', 'Invalid vault status response');
  }
  const { configured, revision, busy, recovery_required } = status;
  const next_action = recovery_required ? 'operator_recovery' : busy ? 'wait'
    : configured ? 'reuse_existing_login' : 'authorize_once';
  return { configured, revision, busy, recovery_required, next_action,
    ready: next_action === 'reuse_existing_login', live_access_verified: false };
}
