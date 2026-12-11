import { SafeError } from './files.mjs';

export const ONBOARDING_INSTRUCTIONS = [
  'This plugin runs the actual Codex CLI on the MCP host; it is not Devin’s native ChatGPT-plan connection.',
  'For GPT inside Devin without a separate CLI, use Devin’s native connection if your plan supports it.',
  'The authorized worker receives usable account credentials. Use only trusted private runners and trusted workloads; not public CI or shared or untrusted VMs.',
  'Call codex_auth_status before the first Codex task and follow next_action.',
  'Ask for official device authorization only when request_device_login is true.',
  'For current_cloud_session, show device_login.verification_url and device_login.terminal_command to the owner. The owner starts it in the private VM terminal; never run it as an agent or relay the terminal code. Recheck once they confirm. For prepared_cloud_session, the owner runs npm run onboard -- --confirm-private-session in the private VM terminal.',
  'If authorization_location is trusted_vault_host, perform vault setup on that host instead.',
  'A configuration, network, or Devin identity error is not a reason to sign in again.',
  'Never create a VM-local vault as a fallback, copy credentials, or recover a lease automatically.',
  'A ready status does not verify live model access.',
].join(' ');

const STATUS_GUIDANCE = {
  reuse_existing_login: 'The vault already has a login. Do not ask the user to sign in again.',
  authorize_once: 'The vault is reachable and empty. Use the official device authorization once.',
  wait: 'Another worker holds the lease. Wait for it to finish; do not sign in again.',
  operator_recovery: 'Stop and ask the vault operator to review the lease. Do not recover it automatically.',
};

// Stable action codes for callers. Keep the original safe error code for
// clients that already handle it; never attach values or remote response text.
const FAILURE_GUIDANCE = {
  CONFIG: ['configure_connection',
    'Configure the existing vault connection first. For Cloud vault mode, install the prepared personal bundle with a reachable private HTTPS origin. The VM cannot use the PC’s loopback address. If the owner explicitly wants VM-only login, it requires a different bundle and does not share login across VMs. Do not sign in or initialize a vault as a fallback.'],
  VAULT_UNREACHABLE: ['check_vault_route',
    'Check that this worker can reach the existing vault. For Cloud, check the private HTTPS route from the VM; the PC’s loopback address is not reachable.'],
  IDENTITY_UNAVAILABLE: ['prepare_devin_oidc',
    'Check the Cloud blueprint and its Devin OIDC helper. This is the VM’s identity, not the user’s Codex login.'],
  UNAUTHORIZED: ['verify_vault_access',
    'Check the HTTPS proxy access policy first if present. For OIDC, verify issuer, audience, organization, and requesting user. For a personal token connection, check its private configuration. Do not request a Codex login.'],
  VAULT_RESPONSE: ['verify_vault_endpoint',
    'Check that the origin points to the existing vault and that the HTTPS proxy returns the vault status response.'],
  VAULT_ERROR: ['check_vault_service',
    'Check the vault or HTTPS proxy health. Ask the operator to inspect sanitized service diagnostics; do not sign in again.'],
  BUSY: ['wait', STATUS_GUIDANCE.wait],
  RECOVERY_REQUIRED: ['operator_recovery', STATUS_GUIDANCE.operator_recovery],
  SESSION_LOGIN_REQUIRED: ['check_auth_status', 'No VM-local login is saved. Check codex_auth_status; only start the official login in the user’s trusted private VM terminal.'],
  SESSION_AUTH_INVALID: ['review_session_cache', 'The saved VM login is invalid or not private. Stop; never read, copy, or automatically replace it.'],
  SESSION_BUSY: ['wait', 'A task or login is in progress in this VM. Do not clear the lock automatically.'],
  NOT_CONFIGURED: ['check_auth_status',
    'Check codex_auth_status. Only that check can confirm that device authorization is the next step.'],
  ALREADY_CONFIGURED: ['check_auth_status',
    'A login is already saved. Check codex_auth_status without replacing the account.'],
};

// Status is not a credential read. Keep the allowlist and next action shared
// by the MCP, doctor, and the noninteractive onboarding check.
export function onboardingStatus(status, { preparedCloud = false } = {}) {
  if (typeof status?.configured !== 'boolean' || typeof status.busy !== 'boolean'
    || typeof status.recovery_required !== 'boolean' || !Number.isSafeInteger(status.revision) || status.revision < 0) {
    throw new SafeError('VAULT_RESPONSE', 'Invalid vault status response');
  }
  const { configured, revision, busy, recovery_required } = status;
  const next_action = recovery_required ? 'operator_recovery' : busy ? 'wait'
    : configured ? 'reuse_existing_login' : 'authorize_once';
  const request_device_login = next_action === 'authorize_once';
  const authorization_location = preparedCloud ? 'prepared_cloud_session' : 'trusted_vault_host';
  const guidance = request_device_login
    ? `${STATUS_GUIDANCE.authorize_once} ${preparedCloud ? 'Have the owner run npm run onboard -- --confirm-private-session in the trusted private VM terminal. The official login code must not be sent to chat.' : 'Run account setup on the trusted vault host, not on a Cloud VM.'}`
    : STATUS_GUIDANCE[next_action];
  return { configured, revision, busy, recovery_required, next_action, guidance, request_device_login,
    ...(request_device_login ? { authorization_location } : {}),
    auth_scope: preparedCloud ? 'personal_cloud_vault' : 'vault',
    ...(preparedCloud ? { login_reuse: 'eligible_vms_same_vault' } : {}),
    ready: next_action === 'reuse_existing_login', live_access_verified: false };
}

export function onboardingFailure(error, { authCheck = false } = {}) {
  const safe = error instanceof SafeError;
  const code = safe ? error.code : 'INTERNAL_ERROR';
  const known = Object.hasOwn(FAILURE_GUIDANCE, code);
  if (!known && !authCheck) return null;
  const [next_action, guidance] = known ? FAILURE_GUIDANCE[code] : [
    'stop_and_report', 'Report that status could not be verified. Leave the vault and account unchanged.',
  ];
  return { error: code, message: safe ? error.message : 'Cannot verify onboarding status', next_action, guidance,
    request_device_login: false, ready: false, live_access_verified: false };
}
