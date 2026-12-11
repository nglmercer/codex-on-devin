# Architecture and operations

## Boundaries

The Devin plugin is a stdio MCP server running on the **session machine**. It
spawns the unmodified official Codex CLI in an explicit project directory.
Only the private credential vault runs on the persistent host. Repository
contents and command execution do not go through the vault.

The vault serves exactly one ChatGPT account. Deploy separate instances and
tokens for different accounts. This is a trusted personal tool, not a public
multi-tenant API. Anyone holding its worker token can acquire the account's
credentials when it is free. Treat that token as an account secret, install at
personal scope, and authorize only session machines you trust. The vault's
administrator and the Devin session machine can access credentials at runtime.
Encryption at rest does not change those trust boundaries. OIDC proves
eligibility to request credentials, not isolation after they're delivered.
Do not use personal account credentials with untrusted checked-out code,
public CI, or arbitrary shared Cloud runners.

The optional personal Cloud distribution authenticates workers using Devin
workload identity instead of a static worker token. The server pins the issuer,
audience, org_id and requesting_user_id, and verifies RS256/ES256 signatures
against that configured issuer's JWKS. Other users and service sessions without
the pinned requesting user are rejected. This is still one personal account,
not a multi-tenant service. See docs/hybrid-onboarding.md for deployment and
the remaining real-Cloud acceptance requirements.

## Credential lifecycle

1. Generate a stable vault encryption key, a worker token and a separate admin
   token. Store them privately outside source control.
2. Run official device login on a trusted computer using a fresh temporary
   CODEX_HOME. Explicit import of an existing cache is also supported.
3. The import endpoint writes a validated ChatGPT auth cache into an
   AES-256-GCM envelope. The data directory is `0700`, files are `0600`, and each
   update uses fsync plus an atomic rename. A pinned Cloud identity may initialize
   an empty vault exactly once. Existing-account replacement remains admin-only;
   the empty-state check and write are serialized as one transaction.
4. A worker acquires the exclusive account lease before writing its dedicated
   CODEX_HOME. A concurrent worker is rejected with BUSY.
5. During the task it heartbeats, syncing the latest cache and credential
   revision. Codex itself owns OAuth renewal; this project does not call or
   reimplement private OpenAI endpoints.
6. After the subprocess and its pipes close, the worker creates a private,
   lease-specific recovery copy and removes the shared auth.json path **before**
   releasing the vault lease. This prevents another MCP process on the same VM
   from losing its new cache to late cleanup. Successful synchronization deletes
   the recovery copy. Failure retains it for operator recovery.

API keys, access-token environment overrides, inherited provider URLs and vault
secrets are removed from the CLI child environment. The CLI runs with a dedicated
home, ignored user configuration, forced ChatGPT authentication, a fixed sandbox
and no interactive approvals. Project instructions remain in effect.

The parent process redacts known account tokens from tool output. Arbitrary
stderr and command results are not retained. Only bounded agent messages,
status, usage and sanitized metadata are exposed. Redaction is defense in depth,
not a substitute for trusting the repository and session machine.

## Leases, refresh rotation and failures

Refresh tokens can rotate. A static base64 auth.json saved once as a Devin
secret does not reliably preserve updates from one VM to another. That is why
this project has a writable persistent vault instead of a fixed seed token.

The vault accepts updates only for the current lease ID and credential revision.
Its default lease TTL is 90 seconds and workers heartbeat every 20 seconds.
Heartbeat and final-release operations are serialized on the worker; vault
mutations are serialized before durable writes.

Expiry **quarantines** the account rather than assigning it to a new worker.
A partitioned process may still hold an old cache and remain able to call
OpenAI. An ordinary TTL lock with automatic reassignment would create a token
rotation race. An expired owner can still save its final cache and release its
own lease. Otherwise only the admin recovery endpoint clears it, after the
operator confirms that the old worker has stopped.

No external file-sync scheme can guarantee preservation of a token written
immediately before a VM is abruptly destroyed. Periodic sync narrows that
window; recovery can require another login. Do not advertise perpetual
authentication or unlimited usage. Credentials and product access can be revoked
independently of storage, including for accounts with OSS program benefits.

Cancellation sends SIGTERM to the entire Linux process group, then SIGKILL if
it has not exited within three seconds. Signal handlers and stdin EOF stop
active work and try final synchronization. A killed parent, network partition or
machine termination may require the recovery flow above. This implementation
targets Linux Devin session machines.

## HTTP surface

Every endpoint requires a bearer token. HTTP is accepted by the **client** only
on a literal loopback hostname; remote origins must use HTTPS. Redirects are
rejected so bearer credentials cannot follow an unexpected redirect. The vault
binds to loopback by default; the Docker container listens internally and
Compose publishes only to the host loopback. A trusted host reverse proxy
terminates HTTPS. Do not use proxy access logs that record authorization headers
or request bodies.

| Route | Credential | Purpose |
| --- | --- | --- |
| `GET /v1/status` | Worker | Safe configured/revision/busy/recovery metadata |
| `POST /v1/lease` | Worker | Acquire one exclusive lease and latest credentials |
| `POST /v1/heartbeat` | Worker | Renew current lease and save a rotated cache |
| `POST /v1/release` | Worker | Save final state and release current lease |
| `PUT /v1/credentials` | Admin | Initial import or explicit revision-checked replacement |
| `POST /v1/recover` | Admin | Operator-confirmed recovery after stopping old worker |

When OIDC is enabled, the pinned personal identity can call the four worker
routes and initialize an empty account via PUT /v1/credentials. It cannot use
the revision field to replace an existing account or call /v1/recover. The
server's existing worker/admin tokens continue to work for trusted local
workers and operations; they are never embedded in the Cloud distribution.

Automatic local onboarding creates configuration with exclusive files, rolls
back a partial pair on a collision, and serializes concurrent setup attempts.
Desktop stores only selected absolute paths, preserves other MCP entries, and
can start its own selected vault after reboot. Existing account state, leases
and stale locks are never discarded during this process.

There are no public credential export routes or browser CORS endpoints.
Credential responses use `Cache-Control: no-store`. Request bodies are bounded
to 192 KiB and auth caches to 128 KiB. HTTP errors never include credential
payloads. Random worker/admin tokens must each have at least 32 characters and
must differ. The configuration helper generates 256-bit tokens.

## Backup and restart

Keep the encrypted vault state and its encryption key backed up securely. A
backup without the key is unusable. An old state backup may contain a revoked
refresh token; prefer reauthorizing the account to replaying old state. The
encryption key is provided through the host's private configuration, not stored
in the data volume.

Run exactly one vault process for a data volume. An exclusively created
`writer.lock` prevents accidental concurrent writers. Graceful shutdown removes
it. After a crash:

1. Stop the vault deployment and verify no other vault uses that volume.
2. Remove only `writer.lock`, leaving `vault.enc.json` intact. With Compose:

   ```bash
   docker compose --env-file vault.env stop vault
   docker compose --env-file vault.env run --rm --no-deps vault node -e 'require("node:fs").unlinkSync("/data/writer.lock")'
   docker compose --env-file vault.env up -d vault
   ```

3. Any worker lease stored before the crash remains active/quarantined. Follow
   the worker recovery procedure in README only after stopping that worker.

To rotate a leaked worker token, stop workers, change `VAULT_TOKEN` in the
private host configuration, recreate the vault container and update the plugin
connection. An actively compromised worker may already hold ChatGPT tokens;
revoke that account authorization too. Reconnect when necessary. Changing the
vault encryption key without re-encrypting/reimporting state will make it
unreadable; this release does not include online encryption-key rotation.

## Distribution and validation

The plugin source is `.devin-plugin/plugin.json`, `server/`, `src/`, and
`rules/`. The complete release zip also includes setup tools and operator docs.
No private configuration or data directory belongs in the bundle.

After publishing your own repository, install it by repository URL or ZIP in
Devin and start a new session. Use a real tool call to validate it. A marketplace
contribution is a separate reviewed wrapper pointing to the vendor repository
at a full 40-character commit SHA, per the current marketplace guidelines. Do
not invent a repository URL or commit pin before publishing it.

Required real-account acceptance checks:

- Authorize an isolated profile once and complete a small task in Devin.
- Start another VM and complete a second task without device login.
- Verify that a long-running job saves a renewed auth cache.
- Verify BUSY across two sessions and cancellation from the tool.
- Disconnect the vault and verify that the worker stops; then recover safely.
- Confirm the available model and billing/entitlement with the user's account.

The automated suite uses fake credentials and a fake CLI. Live OpenAI billing,
actual sandbox support inside Devin, HTTPS deployment, account-specific model
access, and the real Devin plugin loader still require those acceptance checks.
