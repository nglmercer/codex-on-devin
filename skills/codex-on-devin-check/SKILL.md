---
name: codex-on-devin-check
description: Check whether the Codex CLI plugin is loaded, where it runs, and what blocks it. Start here for a read-only diagnostic with no login, inference, or account changes.
---

# Check Codex on Devin

Use `/codex-on-devin:codex-on-devin-check` in the Devin CLI, or select
**codex-on-devin-check** from Devin Desktop’s skill picker. This check never runs Codex inference. It does not
install anything, open a login, create a vault, or change permissions.

## Choose what to check

- **Just want GPT models in Devin?** Use Devin's native
  [Sign in with ChatGPT](https://learn.chatgpt.com/docs/sign-in-with-chatgpt)
  connection if eligible. It does not require this plugin or a vault. A normal
  Devin answer is not proof that the independent Codex CLI ran.
- **Want the actual Codex CLI?** Say where to check: Devin Local on the trusted
  PC, a Devin Cloud VM, or the trusted PC through an already approved
  [Local Hands](https://docs.devin.ai/work-with-devin/local-hands) connection.
  Local Hands runs the check **on the PC**. It does not install the Cloud
  plugin, provide the VM with access to the vault, or move the CLI into the VM.

## Check, then report

1. In the selected Devin session, call this plugin's `codex_auth_status`
   with `{}`. If the tool isn't listed, report **MCP not loaded here**.
   Check whether this is a new session after the intended installation and
   whether the plugin is listed in its proper scope. Don't call a native
   Devin feature or a different MCP and count that as this check.
2. If the MCP is missing, an optional terminal check can diagnose a **known**
   installation. Use only an existing, approved checkout or bundle; don't
   search for secret files, print the environment, or guess a vault URL.
   - **Trusted PC or approved Local Hands:** run
     `npm run --silent verify -- --local` from the existing plugin checkout
     **on the PC**. If the operator already provided a custom worker
     configuration path, append `--env /absolute/path/to/worker.env`. Do not
     open or search for that file; the verifier uses it privately.
   - **Cloud VM:** from a known, extracted personal OIDC or session-login bundle run
     `npm run --silent verify` **in the VM**. This checks the
     bundle and vault without starting setup. Exit 0 means an existing login
     is ready, 2 means status was returned but it's not ready, and 1 means
     the check failed. If the bundle or access isn't available, report that
     blocker and stop. Do not use the PC's loopback address in the VM or
     substitute a VM-local vault.
   A terminal check does not prove Devin loaded the MCP in that session.
3. Report the observed `next_action` and explain it in plain language:
   - `reuse_existing_login`: saved login available; no new login needed. If `auth_scope: session`, it belongs to this VM only.
   - `authorize_once`: selected authentication store is available and empty. Report where official
     authorization would happen, using `authorization_location` if present.
     Do not initiate it as part of this check. For `current_cloud_session`,
     tell the owner to open the private VM terminal and run
     `npm run session:login -- --confirm-private-session` from the session-only
     bundle. For `prepared_cloud_session`, have the owner run
     `npm run onboard -- --confirm-private-session` in their private VM terminal.
     Neither flow should relay a device code. For `trusted_vault_host`, use
     only the trusted host’s vault workflow.
   - `wait`: account in use; leave the active job alone.
   - `operator_recovery`: stop; use the operator workflow only with approval.
   - `CONFIG`, `IDENTITY_UNAVAILABLE`, `VAULT_UNREACHABLE`, `UNAUTHORIZED`
     or another failure: report the exact safe error code and which part is
     blocked (settings, VM identity, route, vault access, or response). None
     of these is a request for a new Codex login.
4. State the run location, whether you used the MCP or terminal, and whether
   the vault was reachable, busy or ready **as observed**. Say explicitly:
   **Live inference and cross-VM reuse were not tested.** If live
   verification is needed, offer `@skills:codex-on-devin-smoke` separately.

Never show, copy, or ask for tokens, OAuth files, or private configuration.
Never use `onboard --local` in a Cloud VM. Do not change billing, start a
tunnel, authorize a device, acquire a lease, or run `codex_start` or
`codex_resume` in this diagnostic.
