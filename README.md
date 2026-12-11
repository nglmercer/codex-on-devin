# Codex on Devin

Run the official **Codex CLI on your Devin session machine** using your own
ChatGPT account. Authorize once; later sessions reuse the latest saved login.

Devin delegates a task to Codex in the same workspace and receives its result.
Your ChatGPT plan's model access and usage limits still apply. This is an
independent project, not endorsed by OpenAI or Cognition.

## Project status

Version **0.2.0** targets Linux Devin CLI/Desktop and Devin Cloud workers with
Node.js 22 or later. It uses `@openai/codex@0.177.1`.

| Path | Implementation | Validation |
| --- | --- | --- |
| Local/Desktop | Automatic vault setup, device login and project MCP configuration | Earlier v0.1.0 real-account test passed; v0.2.0 automation has offline coverage and still needs live acceptance |
| Cloud | Personal OIDC distribution backed by a persistent HTTPS vault | Simulated identity/refresh tests passed; deployment and two real VMs remain unverified |
| CI | Node 22/24 workflow included | Pending; the repository owner's Actions usage is billing-blocked |

**No hosted vault service is provided.** The intended Cloud experience is
install → authorize Codex → reuse across sessions, after an operator prepares
the backend and blueprint. The standard source plugin does not provision remote
infrastructure. See the [validation report](docs/validation.md) for exact evidence.

## Start locally

Install Node.js 22+ and Devin CLI, then clone the project and install the plugin:

```bash
git clone https://github.com/nglmercer/codex-on-devin.git
cd codex-on-devin
devin plugins install --local .
npm run onboard -- --local --project /absolute/path/to/your-project
```

Complete the official device-code login when prompted, then open a **new Devin
session** in your project. No `npm install` is needed for this project's code;
Codex may be downloaded on first use.

Onboarding creates a private local vault, starts it, skips login if an account
is already configured, and writes the project's MCP entry. It preserves other
MCP servers. The worker can restart its selected vault on a later session.
The checkout and configuration must remain at the saved paths.

**Already have a vault?** Select it instead of creating a second authority:

```bash
npm run onboard -- --local --dir /absolute/path/to/existing-vault --project /absolute/path/to/your-project
```

If an older `codex-on-devin` MCP entry conflicts, review it and add `--replace`.
For this command, that flag updates only the MCP entry, never the ChatGPT account.
Default vault directory: `~/.local/share/codex-on-devin/vault`.

## Use a prepared Cloud installation

Install the operator-provided Cloud ZIP at **personal scope** in Devin's
**Customize → Plugins**. Ask Devin to check `codex_auth_status` and follow its
`next_action`. The operator can also run `npm run --silent onboard -- --check`
from the extracted bundle to check the connection without signing in.

If the vault is reachable and no account is saved, Devin runs the bundled
onboarding and shows the official Codex device authorization. Once completed, new VMs obtain their own Devin
workload identity and reuse the same account without copied vault tokens.
If an account is already configured, no new login is performed.

The operator must first deploy one persistent HTTPS vault, bind it to the
correct Devin organization **and requesting user**, and prepare the blueprint.
That setup is documented in [Cloud onboarding](docs/hybrid-onboarding.md).
This path has not yet been accepted against real Cloud VMs.

## Delegate a task

Ask Devin:

> Use Codex to review this project for validation bugs. Start with a read-only
> task and report the findings before making changes.

The plugin includes the everyday delegation rule. Its five tools are:

| Tool | Purpose |
| --- | --- |
| `codex_auth_status` | Check saved login and account availability; does not prove live model access |
| `codex_start` | Start a task in an absolute project directory |
| `codex_get` | Poll progress or read the final result |
| `codex_resume` | Continue a completed job on the same machine, retaining its thread and sandbox |
| `codex_cancel` | Stop the process group and synchronize credentials |

Example `codex_start` arguments:

```json
{
  "cwd": "/home/devin/project",
  "prompt": "Review input validation and report concrete issues",
  "sandbox": "read-only",
  "wait_seconds": 10,
  "timeout_seconds": 1800
}
```

Polling waits at most 45 seconds per call. Long tasks continue in the background.
`workspace-write` is the default sandbox; use `read-only` for reviews and smoke
tests. `model` is optional and must be available to your account.

## How login persists

One encrypted vault is authoritative for the account. A worker acquires an
exclusive lease, loads the latest credentials into a private Codex home, and
lets the official CLI renew them. It saves updates during the task and before
releasing the lease. Future sessions load that saved state.

- **One active task per account.** Another worker receives `BUSY` and waits.
- **Authentication is shared; workspace and thread history stay on their VM.**
- **Revocation or a lost refresh during a crash can require reconnecting.**
- **An unreachable vault stops work.** It never triggers a separate VM login,
  silent API billing, or automatic lease recovery.

Keep the vault on an available persistent host. A vault on your PC requires
that PC to be on and reachable. Snapshots do not save subsequent token updates;
see [the Devin persistence comparison](docs/devin-cloud-persistence.md).

## Guides

| Guide | Audience |
| --- | --- |
| [Automatic and Cloud onboarding](docs/hybrid-onboarding.md) | Installers preparing the login-only experience |
| [Operator setup and troubleshooting](docs/operator-setup.md) | Vault hosting, manual connections, backup and recovery |
| [Architecture and security boundaries](docs/architecture.md) | Developers and security reviewers |
| [Devin persistence comparison](docs/devin-cloud-persistence.md) | Reviewers evaluating secrets, snapshots and OIDC |
| [Validation report](docs/validation.md) | Maintainers checking what has actually been tested |

Two optional operational skills ship with the plugin: `codex-on-devin-smoke`
requests approval before live subscription use; `codex-vault-operator` covers
setup and recovery and requires confirmation that the previous worker stopped.
They do not preapprove tools or change organization policy.

## Development

```bash
npm run check
npm test
python3 test/package_test.py
npm run test:integration
```

Automated tests use fake credentials and a simulated CLI, without OpenAI calls.
Integration tests need TCP listeners and real child-process pipes. For restricted
hosts, run the offline suite with `node --test --test-isolation=none`; opt-in
integrations remain skipped. Live account checks are separate.

Build a source ZIP:

```bash
python3 bin/package.py --output /path/to/codex-on-devin-v0.2.0.zip
```

The allowlist excludes private runtime state, env files and local Devin overrides.
Python is required for packaging, not for running the worker or vault.
See [operator setup](docs/operator-setup.md#package-a-release) for Cloud bundles.

## References and license

- [Official Codex authentication](https://learn.chatgpt.com/docs/auth)
- [Devin plugins](https://docs.devin.ai/product-guides/plugins)
- [Devin workload identity](https://docs.devin.ai/product-guides/oidc)
- [Devin marketplace](https://github.com/CognitionAI/devin-marketplace)
- [Cognition's Claude Code on Devin reference](https://github.com/CognitionAI/claude-code-on-devin)

[MIT license](LICENSE). The Cognition project informed the architecture; its
implementation was not copied.
