---
trigger: always_on
---

Use codex_auth_status before the first delegation to check saved authentication.
Delegate a concrete task using codex_start with the absolute project cwd. Poll
codex_get with the returned job_id; tool calls wait at most 45 seconds. Inspect
the final status and validate changes before reporting success. Use codex_resume
for follow-up work on a completed job on this machine. Use codex_cancel to stop
a job. Do not have Devin and Codex edit the same files concurrently.

Credentials are maintained by the private vault. Never read, display, copy into
chat, or commit auth.json, vault.env or worker.env. Never ask the user to paste
ChatGPT tokens into chat. Setup happens once on their trusted computer. A busy
account requires waiting for the other job. A recovery-required vault needs the
operator to stop the old worker before recovering it. Do not recover or replace
account credentials automatically. Account/model entitlement or quota failures
must be reported; never silently switch billing or promise unlimited usage.
