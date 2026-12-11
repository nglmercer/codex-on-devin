---
name: codex-vault-operator
description: Operate the private Codex on Devin credential vault during initial setup, backup, worker-token rotation, lease recovery or account reconnection. Require explicit operator confirmation before recovery and protect all credentials.
---

Read README.md, docs/architecture.md and docs/hybrid-onboarding.md before acting.
Identify the intended vault and affected workers; operate only the user-selected
personal account. Inspect safe status metadata without reading private payloads.

- For initial setup, reuse existing private configuration. Generate it only
  when absent. Deploy on a persistent trusted host; loopback is for local tests,
  while Devin Cloud needs an HTTPS origin reachable from its VMs. Do not expose
  the raw HTTP listener. Run the official device setup on the trusted computer
  and let the user complete authorization in their browser. Never request a
  password, token paste or an unrequested import of a personal auth cache.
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
