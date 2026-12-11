---
name: codex-vault-operator
description: Perform approved maintenance on the existing private Codex CLI vault. Use the read-only check skill for setup errors; never auto-recover a lease or replace credentials.
triggers: ["user"]
---

Read README.md, docs/architecture.md and docs/hybrid-onboarding.md before acting.
Start with the read-only `@skills:codex-on-devin-check` result. A Cloud
connection error is not an account-reconnection request. Native Devin
**Sign in with ChatGPT** does not use this vault.

Confirm the target vault, trusted host, affected workers, and exact
operator-approved change. Scope any write to that vault; do not scan
for or read credential payloads, dump environment variables, start a new
vault in a Cloud VM, or copy an authorization cache to the VM. This skill
does not grant approval for maintenance, backup, live inference, or recovery.
Local Hands, if already approved, operates on the PC and does not give the
Devin Cloud VM access to the vault.

- For initial setup, reuse existing private configuration. Generate it only
  when absent. Deploy on a persistent trusted host; loopback is for local tests,
  while a prepared Devin Cloud VM needs an approved private HTTPS route to
  that same vault. Do not publish a port or create any tunnel automatically.
  Follow the status result's `authorization_location` for a genuinely empty
  vault; use only the official flow and let the user authorize in their
  browser. A saved login does not require reauthorization. Never request a
  password, token paste or an unrequested auth-cache import.
- Prefer automatic local onboarding or a preconfigured personal Cloud bundle.
  Workload identity authenticates Cloud workers, not the ChatGPT account. Pin
  both org_id and requesting_user_id server-side; never trust a decoded unsigned
  JWT or give an organization access to a member's subscription. Cloud identity
  can initialize an empty vault, not replace its account or recover its lease.
- For backup, agree on a private destination and a pause window. Stop or quiesce
  workers and the vault before taking a consistent snapshot. Back up encrypted
  state and the existing encryption key together, retaining restricted access;
  possession of both permits decryption. Do not send either into chat, source
  control or a public artifact. Do not regenerate a key to restore old state.
- For worker-token rotation, confirm the affected connections and pause their
  workers. Generate the replacement privately, update the vault and those
  personal connections, then restart/reconnect them. Do not print either token
  or silently rotate the admin or encryption key. If a worker was compromised,
  explain that its copied ChatGPT authorization may also need revocation.
- On `busy`, wait; never clear a live holder's lease. On `recovery_required`,
  obtain explicit confirmation that the previous process/worker is stopped and
  cannot keep using the account. A heartbeat timeout is not proof it stopped.
  Stop if that cannot be established. Preserve any newer private recovery cache
  before clearing the lease. Only after confirmation use the documented
  `bin/setup.mjs --recover --confirm-worker-stopped` procedure.
- On a stale writer.lock, stop every vault instance using that volume and obtain
  confirmation that none remains before removing only the stale lock. Preserve
  vault.enc.json and its encryption key. Never treat a stale file as authority
  to stop or overwrite another deployment.
- For reconnection, obtain user approval for replacing the account. Use the
  documented `bin/setup.mjs --replace` device flow after workers have stopped.
  Import a recovery cache only when the operator explicitly selects that file.

Finish with safe status metadata and a list of completed and pending operations.
Do not claim live model access from a status check. Refer live inference to
codex-on-devin-smoke, including its confirmation before consuming the allowance.
Do not auto-recover, bypass policy, change billing or erase unrecoverable state.
