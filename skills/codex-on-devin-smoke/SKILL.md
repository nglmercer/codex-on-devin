---
name: codex-on-devin-smoke
description: Run opt-in Codex CLI acceptance tests. Verify with fixtures first, then use a real account only after separate approval for the named host and turn budget.
triggers: ["user"]
---

# Verify Codex CLI execution

Use `@skills:codex-on-devin-check` for routine checks. This skill verifies
the **Codex CLI** integration, not Devin's native GPT models. Read
`docs/validation.md` and identify the intended runner and plugin revision.

## Stage 1: No real account

1. In an isolated checkout on a trusted Linux machine, run `npm run check`,
   `python3 test/package_test.py`, and `npm run test:integration`. The
   integration tests use fake credentials and a fake Codex CLI. Don't change
   the installed plugin, connect a real credential, enable billed CI, or
   count unavailable or skipped checks as passes.
2. In the target session run `@skills:codex-on-devin-check`. Record whether
   Devin's MCP loaded, which machine it ran on, and its exact safe status.
   Stop if unavailable, unconfigured, or marked for recovery. Wait if busy.
   Never create a substitute vault, change billing, or manually import auth.

## Stage 2: Explicitly approved live smoke only

Selecting this skill, installing the plugin, or obtaining `ready: true` is
**not live-run approval**. State the trusted private runner, intended scope,
and the exact maximum number of short turns that consume the connected
ChatGPT allowance. Obtain explicit approval for that scope. If approval is
missing, finish with the Stage 1 results. Don't use a shared or untrusted
worker and don't run against a public/open-source repository with persisted
personal credentials. See the official
[trusted-runner guidance](https://learn.chatgpt.com/docs/auth/ci-cd-auth).

1. Default to **one** read-only turn in an empty disposable project directory
   on the approved runner. Call `codex_start` with its absolute path,
   `sandbox: "read-only"`, and the prompt “Reply exactly CODEX_DEVIN_SMOKE_OK
   without modifying files.” Use the account's default model; do not switch
   providers. Poll `codex_get` to a terminal result. Require `succeeded`, the
   expected output, and a free lease afterward.
2. If explicitly included in the approved budget, use one extra turn to
   `codex_resume` the test job with “Reply exactly CODEX_DEVIN_RESUME_OK.”
   Verify it preserves the thread, working directory and sandbox. Never use
   an unrelated job.
3. If explicitly approved, run one bounded cancellation test on a disposable
   test job. Cancel only that job with `codex_cancel`; require terminal
   `cancelled` and a free lease. If the job ends before cancellation, mark
   cancellation inconclusive. Don't kill any unrelated process or recover
   a lease.
4. If a second run on a fresh approved session is within scope and budget,
   check its status first, then run one read-only smoke without any new
   device authorization. A second local process proves local reuse only.
   Only separate fresh VMs can demonstrate cross-VM reuse; only separately
   observed genuine renewal followed by reuse proves refresh persistence.
   Don't induce expiry, edit a token, or infer refresh from `configured`
   or a revision number alone.

Report fixture checks, actual MCP load, live execution, cancellation,
same-machine reuse, cross-VM reuse, and renewal separately. Only claim
what you observed. Don't display credential files or login codes in logs,
tickets, or chat. On failure, stop test-owned work, preserve any private
recovery state, and report the safe error without altering the account.
