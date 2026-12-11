---
name: codex-on-devin-smoke
description: Validate Codex on Devin after changing the plugin, Codex CLI, Node or Devin. Run offline checks first, then an explicitly authorized live smoke, resume, cancellation and authentication-reuse test.
---

Read the plugin README and docs/validation.md. Keep ordinary delegation under
the existing always-on rule; use this workflow only for acceptance testing.

1. Record plugin, Codex, Devin and Node versions. Run `npm run check`,
   `python3 test/package_test.py` and `npm run test:integration` from the plugin
   checkout. These tests use fake credentials and a fake CLI. Report unavailable
   checks as pending, including CI blocked by billing. Do not enable Actions or
   treat a skipped check as passed.
2. Before any live `codex_start` or `codex_resume`, obtain explicit user
   confirmation for this smoke run: explain that up to four short model turns
   will consume the connected ChatGPT account's allowance. Installing, updating
   or reviewing the plugin alone is not approval for live inference. Do not ask
   again if the user already approved this exact live run in the current session.
3. Call `codex_auth_status`. Stop on missing configuration or
   `recovery_required`; wait on `busy`. Do not reconnect, recover a lease, select
   another account, force a model or switch billing automatically.
4. Start a task in a disposable directory using `read-only`, the account's
   default model and the prompt "Reply exactly CODEX_DEVIN_SMOKE_OK without
   modifying files". Record job_id. Call `codex_get` explicitly, polling until
   terminal status; require succeeded and the expected response.
5. Continue that job with `codex_resume`, asking for CODEX_DEVIN_RESUME_OK.
   Verify the original thread_id, cwd and sandbox are preserved.
6. Start a controlled read-only task that waits using `sleep 120`. Once running,
   cancel it with `codex_cancel`. Verify cancelled, that the test-owned process
   stopped, and that `codex_auth_status` reports a free lease. Do not kill other
   processes or cancel an unrelated account holder.
7. Stop only the test-owned MCP process after its tasks have ended. Start a fresh
   MCP process/session against the same vault and repeat the small smoke. Confirm
   no device authorization was requested. If the client cannot restart safely,
   leave that check pending and have the user open a fresh session.
8. Report exact outcomes and distinguish native plugin loading from a project
   MCP override. Local process reuse does not prove two-VM Cloud reuse or a real
   OAuth token rotation. Mark those checks separately; never infer refresh
   rotation from configured=true or revision=1.

Never inspect or display auth.json, worker.env, vault.env or token values.
Keep the report free of credentials. On failure, stop test-owned work, preserve
private recovery files and report the error without changing account state.
