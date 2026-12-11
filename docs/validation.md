# Validation — 2026-12-11

## v0.4.2 guided VM-only device login

- Ran the packaged stdio launcher from an installed plugin directory with
  spaces and quotes. An empty VM returns the official verification URL and
  exact terminal command. No one-time code is returned in MCP data.
- The exact returned command refuses noninteractive login. In a
  pseudo-terminal, the fake CLI prints a synthetic code and saves a private
  ChatGPT cache. Rechecking that VM sees the saved login, and a fake Codex turn
  completes with no vault call or API-key fallback. Interrupting an in-progress
  login releases the VM lock so the owner can retry.
- The real CLI version and device-login flag were verified locally without
  requesting a code. Installing the ZIP in a real Devin Cloud session,
  authorizing an actual account, and verifying live model access remain
  pending. Windows and CI are also pending.

## v0.4.1 persistent Cloud reuse

- The packaged Cloud test now authorizes exactly once through the real
  onboarding command in a pseudo-terminal using only a fake Codex binary.
  Noninteractive authorization is rejected. The test stops the first worker,
  reopens the encrypted vault from disk, and starts a fresh worker with no
  local state or prior conversation. It uses the rotated simulated credentials
  with no second authorization.
- This does not verify an actual Devin plan, private route, production OIDC or
  a real OpenAI login or token renewal. Deploy a dedicated test-only vault and
  complete the real two-VM staging checks before touching personal credentials.

## v0.4.0 optional single-VM login

- 44 Node tests and five package tests passed on CachyOS. A real stdio
  launcher and pseudo-terminal exercised the session-only ZIP with a fake
  device login, private cache, second check and a fake Codex turn.
- This distribution does not make a request to a vault. The account cache
  does not transfer to a different VM. The terminal command refuses to
  launch device authorization from noninteractive agent commands.
- Official device authorization on a real Devin Cloud VM, live model access,
  Windows and GitHub Actions are pending. The separate persistent-vault mode
  still needs the two-VM private-route staging acceptance.

## v0.3.0 guided verification

- `npm run check`, four packaging tests, and 40 Node tests passed on CachyOS
  using Node.js 26.15.0. The tests include the launched stdio MCP, terminal
  verification, proxy failures, and actual Cloud packaging.
- The packaged Cloud simulation uses two isolated local Linux worker processes
  and a disposable loopback HTTPS vault with synthetic OIDC identity and
  credential state. It checks rejection, cancellation, exclusive access and
  reuse after a **simulated** refresh; no model or account was used.
- The safe status check does not prove live model access, account refresh, or
  Cloud install or plan compatibility. See the [Cloud acceptance checklist](cloud-acceptance.md)
  for the two real staging VMs. Keep CI and actual Cloud acceptance pending.

## v0.2.0 automatic onboarding and Cloud identity

- `node --test --test-isolation=none`: 27 passed, 0 failed, 2 opt-in integration tests skipped.
- `python3 test/package_test.py`: 4 passed, including a Cloud bundle with fixed public origin and no manual worker-token placeholder.
- `npm run check`: passed.
- Explicit opt-in integration run: 27 passed, 2 failed because this execution environment rejects `listen` with `EPERM` on 127.0.0.1. These are blocked checks, not passing integrations; the production listener and real child-process path still need a normal-host rerun for this version.
- Added tests cover configuration preservation/rollback, concurrent setup, local auto-start decisions, private-file protections, safe diagnostics, other-MCP preservation and matching pinned-CLI discovery.
- OIDC tests use generated RSA/P-256 test keys and an in-memory HTTP handler. They verify signatures, issuer/audience/org/user binding, expiration, JWKS failure, one-time initialization, shared local/Cloud leases, refresh reuse and denial of account replacement/recovery.
- Source and action contract checked against CognitionAI/actions commit `962affd4b68d6c7e605227a296f56c7a98989e22`; the example blueprint pins that action. No actual Devin OIDC token was read or used.
- The Cloud bundle is personal and requires a predeployed HTTPS vault and pinned identity. No public service, infrastructure deployment, real device login or paid inference was performed for v0.2.0.
- Real local auto-start/onboarding, reboots, current Desktop loader behavior, Cloud claims/JWKS interoperability and two real VMs remain acceptance work. The report below applies to the previous v0.1.0 implementation.
- CI remains pending because GitHub Actions is billing-blocked; local checks are not a CI result.

## Original restricted-environment checks

- Runtime: Node.js 26.15.0, Linux.
- `node --test --test-isolation=none`: 15 passed, 0 failed, 2 skipped.
- `npm run check`: JavaScript, Bash launcher and manifest checks passed.
- Installed Codex CLI 0.177.1 accepts the configured global flags and resume command help.
- This environment did not run real OpenAI inference. It denies socket listeners and subprocess pipe operations needed by the two opt-in integration tests.

## User-supplied Devin acceptance report

The user supplied a report from a separate Devin agent running in a normal local
terminal. The following results are recorded from that report, rather than
claimed as live account tests repeated by the restricted environment:

- Devin CLI: 3000.17.16 (fd34b432f577); Node.js 26.15.0; npm 12.3; Codex CLI 0.177.1; Linux 7.6-3-cachyos x86_64.
- `npm run check` passed before and after the reported .gitignore change.
- `npm run test:integration`: 17 passed, 0 failed, 0 skipped, before and after that change.
- Plugin installation succeeded at local scope, without an organization-policy exception.
- A fresh Devin CLI session loaded the native plugin with worker.env values inherited by the parent process. `codex_auth_status` confirmed saved credentials and a free account lease.
- Official device authorization completed once. The local vault remained configured, with revision 1, busy false and recovery_required false at the end of the reported test.
- Real read-only Codex tasks returned CODEX_DEVIN_SMOKE_OK and succeeded.
- `codex_resume` preserved the original thread, working directory and sandbox, and returned CODEX_DEVIN_RESUME_OK.
- Cancellation terminated a controlled sleep task and released the account lease.
- An explicit `codex_get` returned an already completed task without another inference request.
- A second MCP process/session completed a real task with the same saved account and no new device authorization.
- npx download was slow; setup succeeded using the already installed matching CLI through CODEX_BINARY.
- `.local/` and `*.local.json` were added to .gitignore. Private env files and state retained restricted permissions.

### Desktop connection distinction

The already running Desktop plugin process had not inherited the worker
connection values and returned the expected CONFIG error. The tester therefore
used `.devin/mcp_config.local.json` with the same server name, invoking Node with
`--env-file` and the private worker.env path. That project MCP entry replaced the
plugin server entry without duplicating it. Other existing MCP entries were
preserved. Temporary test-specific permission rules were local configuration,
not part of the distributed plugin.

This validates the native loader in a fresh CLI session and the MCP route in
Desktop. It does not establish that an existing Desktop process automatically
receives a newly configured plugin connection.

### Version cross-check

The supplied report called the plugin v0.0. A subsequent read-only
`devin --process-model in-process plugins info codex-on-devin` returned **0.1.0**,
matching package.json, the plugin manifest and MCP server metadata. No source
version change was needed.

This was the historical v0.1.0 cross-check. The current implementation is v0.2.0
and has not replaced the installed plugin or changed the running private vault.

## Publication and marketplace checks

- The public source repository is available at https://github.com/nglmercer/codex-on-devin.
- The complete marketplace checkout passed `python3 scripts/validate.py --fix` and the structural validator with the new wrapper.
- The new vendor pin was fetched successfully through the local GitHub MCP host.
- The full `--fetch` run could not verify remote pins from the restricted execution environment. Its generic “not found” output is not evidence that published commits are missing; the new pin was independently fetched from GitHub.
- CI results are not claimed as passing. The marketplace change is intended as a draft while live v0.2.0 and Cloud acceptance remain outstanding.

## Still pending

- A persistent vault deployed over HTTPS and a real two-VM Devin Cloud acceptance test.
- A real OAuth token renewal carried from one VM to another. Revision 1 in the supplied report does not itself demonstrate a refresh-token rotation; automated tests cover simulated rotation.
- Desktop connection setup through the native plugin's saved credentials UI, without relying on a project MCP override.
- CI execution on Node 22 and 24. The workflow is configured, but no CI run is claimed. GitHub Actions may remain unavailable because of the user's billing restrictions; record that as pending verification rather than treating it as a pass.
- Marketplace draft submission and acceptance; source publication is complete. A hosted vault and release deployment remain unverified.

## Release packaging follow-up

- A source allowlist now excludes the live test's `.local/`, `.devin/` and `data/` directories from release ZIPs.
- Three packaging checks passed locally: private state exclusion, rejection of a secret file accidentally added inside distributed sources, and rejection of a symlink to private content.
- No real account tokens or private test configuration were read to prepare the release package.
