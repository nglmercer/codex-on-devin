# Automatic onboarding and Devin Cloud

The intended user experience is **install the plugin, authorize Codex once,
and reuse the login**. The installation handles storage and worker connections.
Users should not create infrastructure or copy secrets for each session.

This guide explains the implemented paths and the operator preparation needed
for Cloud. No production vault service is hosted by this project.

## Choose the installation path

| Path | First use | Worker authentication | Persistent account state |
| --- | --- | --- | --- |
| Local/Desktop | Automatic onboarding, then official device login if needed | Private local worker configuration | Vault on that PC |
| Prepared Cloud bundle (cross-VM reuse) | Owner completes official device authorization only if the vault has no saved login | Session OIDC identity, without a manual vault token | The same persistent HTTPS vault |
| [VM-only bundle](../README.md#use-codex-in-one-cloud-vm-without-a-pc-or-vault) | Plugin gives an official link and owner-only terminal command in each VM without an existing login | No vault | Current VM only |

Only the two vault paths use an authoritative vault for the account. Deploying a second copy
of its credentials is not failover and can create token-renewal races.

## Local installation

Follow the [README quick start](../README.md#start-locally). Onboarding:

1. Creates private configuration only when absent.
2. Starts the selected local vault if it is unreachable.
3. Checks its state and performs device login only for an unconfigured account.
4. Saves the project MCP entry without replacing unrelated servers or permissions.

The default vault location is `~/.local/share/codex-on-devin/vault`. Use `--dir`
to select an existing installation. Keep that directory and the plugin checkout
at their saved paths; private configuration is excluded from release packages.

Open a new Devin session after onboarding. The worker remembers its selected
local vault and can restart it after a reboot. It verifies that the worker and
vault belong to the same connection. Another vault answering on the port, an
expired account lease, or a stale writer lock does not trigger automatic recovery.
Startup diagnostics are written to the private `vault.log` in the vault directory.

`onboard --local --replace` changes only a conflicting MCP entry. Account
replacement is a separate, deliberate [operator procedure](operator-setup.md#reconnect-an-account).

## Prepare Cloud once: operator responsibilities

Devin documents short-lived, renewable session identity tokens and an official
`devin-oidc` CLI. This identity authenticates a VM to the vault. Codex still owns
ChatGPT authorization and token renewal; the vault still stores those updates.

### 1. Make the existing vault reachable

Deploy a single vault with persistent storage and HTTPS using the
[operator guide](operator-setup.md). Keep its existing key, volume and account.
Do not create an empty replacement to add Cloud support.

To work with the PC off, use an **existing approved always-on private host**
with durable storage and an existing private route from Devin Cloud. Keep the
vault listener on loopback behind TLS on the private interface; do not forward
the raw port or use an anonymous public tunnel. A PC-hosted vault does not meet
the PC-off requirement. Infrastructure, DNS, and permissions are operator
decisions; the plugin never provisions them automatically.

First use a separate test-only vault with fake state. For a real account, choose
one authoritative deployment and use only trusted private runners and workloads.
If migrating the existing account rather than doing a fresh official
authorization, perform a separately approved controlled migration following
the operator guide; do not run two independent copies of the same credentials.

### 2. Bind the vault to one personal Devin identity

Add these settings to the **vault server's private environment**:

```dotenv
VAULT_OIDC_ENABLED=true
VAULT_OIDC_ISSUER=https://app.devin.ai
VAULT_OIDC_AUDIENCE=https://vault.example.com
VAULT_OIDC_ORG_ID=authorized-organization-id
VAULT_OIDC_USER_ID=authorized-requesting-user-id
```

Replace the URL and IDs before deployment. Obtain IDs from an authenticated
Devin source; decoding an unsigned JWT is not identity verification. Pin both
organization and requesting user, without email matching or organization-wide
access to a personal subscription. Enterprise deployments use their actual
HTTPS issuer origin.

For Compose, store these entries privately alongside the original vault entries
in `vault.env` and recreate the same service after a controlled stop. For a host
service, add them to its selected private environment file. Do not print or
regenerate the existing encryption key or tokens while editing configuration.

### 3. Prepare the snapshot's tools

Merge [deploy/devin-blueprint.yaml](../deploy/devin-blueprint.yaml) into the
selected blueprint, preserving existing setup. It installs Node 24, Cognition's
OIDC helper and the pinned Codex CLI in a dedicated location.

The worker detects the matching Codex preinstall automatically. Do not put
auth.json, a vault token, device login or account credentials into the snapshot.
Blueprint changes require a new build; session filesystem changes do not update
future snapshots. The blueprint marks the installation as Cloud to block
accidental VM-local onboarding. Its guidance does not establish a VPN or
start a network route; verify the approved route from each fresh VM.

### 4. Build and install the personal Cloud distribution

From a clean source checkout:

```bash
python3 bin/package.py --cloud-url https://vault.example.com --output /path/to/codex-on-devin-cloud.zip
```

The ZIP contains the configured HTTPS origin and `devin-oidc` authentication settings.
It contains no worker token, admin token, encryption key or personal identity ID.
The source checkout is unchanged. The standard and prepared distributions use
the same plugin identity: choose one per installation rather than duplicate MCPs.

Install the prepared ZIP at **personal scope** using Customize → Plugins.
Start a new Linux VM. The MCP announces the onboarding workflow during
initialization. Devin checks `codex_auth_status` and follows `next_action` and
`guidance`. Only `request_device_login: true` calls for device authorization.
Use `authorization_location` to choose between the prepared Cloud session and
the trusted vault host.
Connection errors carry their own next action and never request a new login.
The MCP does not need a custom user prompt to explain these cases.
When the plugin is not yet installed, the same read-only check can be run from
the extracted prepared bundle with `npm run --silent verify`. On the trusted PC,
use `npm run --silent verify -- --local` instead.
It returns a JSON result and never starts the vault, signs in, or runs a model.

| Result | Next step |
| --- | --- |
| `reuse_existing_login` | Use the existing account without another device login. |
| `authorize_once` | The owner runs `npm run onboard -- --confirm-private-session` in the trusted private VM terminal; never post a device code in chat. |
| `wait` | Wait for the current job to release the lease. |
| `operator_recovery` | Stop and contact the vault operator. |
| `CONFIG` / `configure_connection` | Install the prepared bundle with the approved HTTPS origin; don't start a VM-local vault. |
| `IDENTITY_UNAVAILABLE` / `prepare_devin_oidc` | Check the blueprint and the VM's Devin identity helper. |
| `VAULT_UNREACHABLE` / `check_vault_route` | Check the HTTPS route from that VM to the existing vault. |
| `UNAUTHORIZED` / `verify_vault_access` | Check the configured issuer, audience, organization and requesting user. |

Check mode exits 0 when a saved login is available, 2 when the vault responds
but needs action, and 1 on a connection or configuration error. A successful
status check does not test model access.

## What the Cloud identity can do

The vault verifies RS256/ES256 signatures using the configured issuer's JWKS,
plus issuer, audience, expiry, organization, requesting user and session claims.
It never downloads keys from URLs supplied by a JWT. The worker requests a new
identity for each vault call. Identity failure stops the operation; it does not
fall back to an independent login or another authentication mode.

The pinned identity can initialize an empty account once, acquire its lease,
save renewed credentials and release the lease. It cannot replace an existing
account or recover a lease. Empty-state validation and initialization run in
one serialized transaction; supplying an expected revision cannot bypass them.

This is a personal, single-account backend. Another user needs a separate vault
and trust configuration. Missing requesting-user identity, including service
sessions without the configured user claim, is rejected.

## Acceptance required before claiming Cloud readiness

The OIDC path has automated tests with generated signing keys and simulated
credentials. It has not been accepted with actual Devin Cloud tokens or VMs.
Verify all of the following against the deployed installation:

- HTTPS reachability, actual JWKS/claims and the requesting user's Devin plan.
- Rejection of another user, another organization and missing user identity.
- First-VM login, a completed task and a real saved token renewal.
- Second-VM reuse without login, including BUSY while the first owns a job.
- Desktop using that same authority, without cloning its credential state.
- Explicit operator recovery after stopping a failed worker.

Live tasks consume subscription allowance and require the smoke procedure's
approval. CI remains pending while Actions is billing-blocked. See the
[validation report](validation.md) for evidence and remaining checks.

See [Cloud acceptance](cloud-acceptance.md) for the dummy-account gate before
using any real account.

## Sources

Checked on December 11, 2026:

- [Devin OIDC](https://docs.devin.ai/product-guides/oidc)
- [Pinned Cognition OIDC action](https://github.com/CognitionAI/actions/tree/962affd4b68d6c7e605227a296f56c7a98989e22/setup-devin-oidc)
- [Plugin MCP setup](https://docs.devin.ai/product-guides/plugin-mcp-setups)
- [Blueprint reference](https://docs.devin.ai/onboard-devin/environment/blueprint-reference)
- [Codex authentication](https://learn.chatgpt.com/docs/auth)
