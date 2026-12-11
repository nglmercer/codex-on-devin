# Operator setup and troubleshooting

Use this guide to host or maintain a vault. Everyday users of a prepared Cloud
installation should only need to authorize Codex. Start with the
[README](../README.md) for local automatic setup or
[Cloud onboarding](hybrid-onboarding.md) for a prepared OIDC installation.

## Requirements and trust

- Node.js 22+ on the worker and wherever device authorization runs.
- A personal ChatGPT account with Codex access; usage limits still apply.
- One persistent vault host and durable storage for that account.
- HTTPS reachable from Cloud VMs, using a trusted proxy or stable tunnel.
- Python 3 only when building a release ZIP.

The vault operator and authorized session machines can access account credentials
at runtime. Anyone holding the worker token can acquire them while the account
is free. Encryption at rest does not remove that trust requirement. Use personal
plugin scope and separate vaults for different accounts.

## Create a vault manually

For automatic local setup, prefer `npm run onboard -- --local`. For a server,
run the following from the trusted source checkout on its persistent host,
replacing the example origin with your real endpoint:

```bash
npm run configure -- --url https://vault.example.com
```

The command creates `vault.env` and `worker.env` with mode `0600`, refuses
existing destinations and does not print keys. No npm dependencies are required.
Keep these files out of source control and release packages.

| File or value | Where it belongs |
| --- | --- |
| `vault.env` | Private vault host/operator environment |
| `worker.env` | Trusted local worker or manually configured personal connection |
| `VAULT_ENCRYPTION_KEY` | Vault host and protected backup only |
| `VAULT_ADMIN_TOKEN` | Trusted operator only |
| `CODEX_VAULT_TOKEN` | Trusted worker; treat it as access to the ChatGPT account |

### Start with Docker Compose

```bash
docker compose --env-file vault.env up -d --build
```

Compose uses a named persistent volume and publishes only host loopback
`127.0.0.1:8787`. The container runs as a non-root user with a read-only root
filesystem and a writable data volume.

Configure HTTPS on the same host. [Caddyfile.example](../Caddyfile.example)
proxies to the loopback listener; replace its hostname and configure DNS and a
valid certificate. A PC behind NAT may instead need a stable HTTPS tunnel.
Do not expose the raw HTTP port publicly or log authorization headers/bodies.
This project does not provision those network resources.

### Start directly on the host

From the same checkout directory containing `vault.env`:

```bash
node --env-file=vault.env server/vault.mjs
```

`VAULT_DATA_DIR=./data` is relative to the process working directory. Keep that
working directory stable. The automatic local installer sets the correct vault
directory; the [host-service template](../deploy/codex-vault.service.example)
shows explicit paths for a supervised installation. Edit every template path
before use and stop the existing process before enabling a replacement service.
Never run Compose and a host service as two authorities for one account.

## Authorize the account

After HTTPS and the vault are working, run from your trusted checkout:

```bash
node --env-file=vault.env bin/setup.mjs
```

The official Codex device flow displays a link and one-time code. The user
completes authorization in their browser. If required, enable device-code login
in ChatGPT security settings. The temporary login directory is removed after
setup. Repeating setup for a configured account skips login.

To use a preinstalled CLI explicitly, set `CODEX_BINARY` to its absolute path
before invoking setup. Otherwise the matching dedicated preinstall is selected,
then the pinned `npx` package as a fallback.

An explicitly selected existing ChatGPT auth cache can also be imported:

```bash
node --env-file=vault.env bin/setup.mjs --auth-file /private/path/auth.json
```

The project does not search for or import a personal Codex cache automatically.
Never paste auth.json, tokens or encryption keys into chat, issues or logs.

For a prepared OIDC Cloud bundle, onboarding runs on the authorized VM instead;
no administrator credential is sent to that VM. See
[Cloud identity preparation](hybrid-onboarding.md#prepare-cloud-once-operator-responsibilities).

## Connect a standard plugin manually

This is the alternative for installations without a prepared OIDC bundle:

1. Install from `nglmercer/codex-on-devin`, or upload its source ZIP using
   **Customize → Plugins → Add plugin → Upload .zip**.
2. At personal scope, save only `CODEX_VAULT_URL` and `CODEX_VAULT_TOKEN` in the
   plugin's connection, using the private worker configuration.
3. Start a new Devin session and call `codex_auth_status`.

Keep the admin token and encryption key on the vault host. Plugin installation
and authentication are separate; Cloud credentials do not automatically become
local CLI credentials. A `--local` plugin install stays on that device.

To prepare an HTTPS worker configuration from an existing local installation:

```bash
npm run connect -- --from /private/worker.env --url https://vault.example.com --output /private/cloud.env
```

This reuses the worker token and writes only the two worker connection values.
It preserves the source file, encryption key and account, refuses an existing
output, and does not contact or move the vault. You must make the selected
endpoint reach that same authority separately.

### Connect Desktop to an existing vault

```bash
npm run desktop:configure -- --project /absolute/project --worker-env /private/worker.env
```

The helper writes `.devin/mcp_config.local.json` with absolute Node, wrapper and
env-file paths, preserving other servers. Its JSON contains no token values or
permission preapprovals. If the same server name has a different entry, review
it and use `--replace` to update only that entry.

This helper connects an available vault. To also prepare automatic local
startup, use `onboard --local --dir /existing/vault` instead. Restart the Devin
session after either change. Keep local overrides out of Git.

## Diagnose without using the subscription

```bash
npm run doctor -- --env /private/worker.env
```

For a prepared Cloud bundle running inside its VM, use `npm run doctor`; its
public deployment settings and Devin identity select the connection.

Doctor requests only authenticated `/v1/status`. It does not acquire a lease,
download credentials, log in, recover state or call OpenAI. Output contains
configured state, revision, busy/recovery flags, transport and readiness.
A ready result does not prove live model entitlement.

| Exit code | Meaning |
| --- | --- |
| `0` | Configured and available |
| `2` | Reachable but not configured, busy or requiring recovery |
| `1` | Configuration, identity or transport failed |

## Common problems

| Symptom | Action |
| --- | --- |
| `CONFIG` or an old Desktop connection | Check the selected private env file and restart the session; use the Desktop configurator when appropriate |
| `VAULT_UNREACHABLE` | Restore the existing host/network/proxy; do not create another account login |
| `UNAUTHORIZED` | Check that the worker belongs to this vault; for OIDC, check issuer/audience and pinned org/user |
| `IDENTITY_UNAVAILABLE` | Verify the OIDC blueprint and the actual Cloud session identity; no fallback login is attempted |
| `BUSY` | Wait for the current job; one account permits one active lease |
| `RECOVERY_REQUIRED`, `LEASE_EXPIRED` or `LEASE_LOST` | Stop and follow deliberate recovery; an expired heartbeat does not prove the worker stopped |
| Stale `writer.lock` | Stop every vault process using the volume before removing only that lock |
| Slow first Codex download | Preinstall the pinned CLI using the blueprint or an explicit `CODEX_BINARY` |
| Model access or quota error | Report it and use the account's supported access; never silently switch to API billing |

## Backup and migration

Pause workers and stop the vault for a consistent backup. Preserve its encrypted
state and the **same encryption key** together in protected storage. The key is
in private configuration, outside the Compose data volume. Both together permit
decryption; neither belongs in a public artifact.

Do not regenerate a key when restoring existing encrypted state. Old backups
may contain revoked refresh tokens. A worker's newer recovery cache may be
needed if its last update did not reach the vault.

To migrate, stop the old authority, transfer state and its key securely, start
only the destination, and maintain or update the endpoint. The PC and server
must not run independent copies of the same account. This is a controlled
migration, not automatic failover.

## Recover a worker lease

1. Confirm that the previous process/worker is stopped and cannot keep using
   the account. Do not infer this solely from the heartbeat timeout.
2. If available, preserve the newer private cache at
   `~/.codex-on-devin/codex/recovery/<lease-id>.json` through a secure channel.
   If failure preceded that copy, the dedicated Codex home's auth.json may
   still exist. Never upload either file to source control or chat.
3. On the trusted operator machine, recover the lease:

   ```bash
   node --env-file=vault.env bin/setup.mjs --recover --confirm-worker-stopped
   ```

4. If a newer cache was recovered, import it explicitly with
   `--replace --auth-file /private/recovery.json`. Otherwise reconnect when
   saved authorization is no longer valid.

A vault crash may also leave `writer.lock`. Stop all processes using that volume,
then remove only the stale lock, preserving `vault.enc.json` and its key.
See [architecture and operations](architecture.md#backup-and-restart).
OIDC workers cannot recover leases or replace accounts.

## Reconnect an account

After workers have stopped, deliberately authorize replacement:

```bash
node --env-file=vault.env bin/setup.mjs --replace
```

Only a trusted operator can replace an existing account. The local onboarding
flag `--replace` has a different scope: it only updates the MCP entry.
Neither an update nor a network failure authorizes account replacement.

To rotate a worker token, pause affected workers, update the private server
configuration and each affected personal connection, and restart them. Do not
silently rotate the admin token or encryption key. A compromised worker may
already hold ChatGPT authorization; revocation of that authorization may also
be needed. Online encryption-key rotation is not implemented.

## Worker settings

| Variable | Purpose |
| --- | --- |
| `CODEX_VAULT_URL` | HTTPS origin; HTTP is allowed only for literal loopback hosts |
| `CODEX_VAULT_TOKEN` | Worker credential for standard connections |
| `CODEX_VAULT_AUTH` | `token` by default; `devin-oidc` for a prepared Cloud installation |
| `CODEX_PLUGIN_HOME` | Private job metadata and Codex home; default `~/.codex-on-devin` |
| `CODEX_BINARY` | Explicit CLI path, overriding dedicated preinstall discovery and pinned npx fallback |
| `CODEX_WORKSPACE_ROOT` | Optional real-path boundary for project directories |

The CLI uses `-a never` with `read-only` or `workspace-write` sandboxing.
Unsupported approval requests fail; the plugin does not enable sandbox bypass.
Avoid having Devin and Codex edit the same files concurrently. Resume history
stays on its original machine.

## Package a release

From a clean source checkout:

```bash
python3 bin/package.py --output /path/to/codex-on-devin-v0.2.0.zip
```

For one prepared personal Cloud deployment:

```bash
python3 bin/package.py --cloud-url https://vault.example.com --output /path/to/codex-on-devin-cloud.zip
```

The source allowlist excludes live env files, local overrides, auth caches and
data. Cloud packaging embeds only the public origin and OIDC mode, without
modifying source. A generated `deploy/cloud.json` from an extracted distribution
is not accepted as release input; build another distribution from clean source.
Cloud packaging does not deploy a service or configure its trust policy.
