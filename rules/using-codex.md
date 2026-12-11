---
trigger: always_on
---

Use this plugin only when the user wants a separate Codex CLI process. For GPT
inside Devin itself, recommend Devin’s native ChatGPT-plan connection instead,
if eligible. That connection does not provision this MCP. This MCP executes on
its session machine; an approved Local Hands command executes on the PC instead.
Use this CLI mode only for trusted private runners and workloads. An authorized
worker handles usable account credentials; OIDC does not isolate those credentials
from that machine. Never use this flow in public CI or shared/untrusted VMs.

Use codex_auth_status before the first delegation to check saved authentication.
If next_action is authorize_once and authorization_location is
current_cloud_session, show the owner device_login.verification_url and the exact
device_login.terminal_command. The owner runs it in the private VM terminal and
enters its code only on the OpenAI page. Do not run the command yourself, ask
for the code, or paste it into chat. Tell the owner to enable device-code login
in ChatGPT Security if Codex reports it disabled. After the owner confirms,
recheck codex_auth_status and continue a previously requested task only on
reuse_existing_login. There is no second bundle extraction or connection
setup. A different VM does not inherit this login. A failed vault connection
never switches to this mode.
Delegate a concrete task using codex_start with the absolute project cwd. Poll
codex_get with the returned job_id; tool calls wait at most 45 seconds. Inspect
the final status and validate changes before reporting success. Use codex_resume
for follow-up work on a completed job on this machine. Use codex_cancel to stop
a job. Do not have Devin and Codex edit the same files concurrently.

In vault modes, credentials are maintained by the private vault. Never read, display, copy into
chat, or commit auth.json, vault.env or worker.env. Never ask the user to paste
ChatGPT tokens into chat. For a prepared personal Cloud distribution, use the status result's
`next_action`: `reuse_existing_login` needs no action from the user;
`authorize_once` means tell the owner to run
`npm run onboard -- --confirm-private-session` in their trusted private VM
terminal and complete the official device authorization. Never run the login
command yourself or relay a device code; `wait` means another job holds the lease;
`operator_recovery` means stop and notify the vault operator. Onboarding does
not perform inference. If status returns a connection error, report its code
and leave the account untouched. In particular, `CONFIG` means the Cloud
installation is incomplete, not that the account needs a new login. Never run
`onboard --local` from a Cloud VM. Cloud identity and the vault route must
already be provisioned by the operator. Other installations use setup on
their trusted computer. Do not recover or replace
account credentials automatically. Account/model entitlement or quota failures
must be reported; never silently switch billing or promise unlimited usage.
