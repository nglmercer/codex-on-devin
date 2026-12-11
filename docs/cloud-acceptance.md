# Codex on Devin Cloud acceptance

This runbook validates an **exact plugin revision** in two stages. Neither stage
requests a real ChatGPT login or uses a live Codex model. No public port,
reverse tunnel, or personal vault is needed or authorized for these checks.

## A. Repeatable packaged check on Linux

From a trusted checkout (Node 22+, Python 3, Bash, and OpenSSL):

```bash
RUN_INTEGRATION_TESTS=1 node --test test/packaged-cloud.test.mjs
```

The test builds and unpacks the actual Cloud ZIP. A throwaway vault and JWKS
issuer listen on one ephemeral loopback HTTPS port, using a test certificate
that the independent worker processes explicitly trust. Each worker uses a
separate empty home and executes the manifest's stdio launcher. The test
confirms an empty vault requests onboarding, rejects a differently signed-in
requesting user, checks one active lease and cancellation, and verifies a
second worker receives the first worker's **simulated** refreshed state.
The fixture uses synthetic signed workload JWTs and a fake Codex CLI with
dummy credentials. It never talks to Devin or OpenAI. It also does not test
whether Devin's actual client surfaces MCP instructions or descriptions.

## B. Run on two fresh Devin Linux VMs, only when approved

1. Confirm the actual organization, session mode, permitted usage/credits and
   Linux snapshot. Do not infer free usage from Desktop/CLI model names or from
   an available selector. If approved infrastructure or a reachable private
   route is absent, record **blocked** and stop. Do not add public exposure or
   widen a network profile just to pass.
2. Prepare a **dedicated, test-only** vault reachable by the VM over an already
   approved private HTTPS route. It must not contain, mount, or forward to real
   account data. Use independent keys, restrict access, and use a valid
   certificate trusted by both VMs. Pin the official issuer, exact HTTPS
   audience, organization and requesting test-user claims. Obtain IDs through
   authorized sources. No JWT, authorization headers, private keys, or
   credential values belong in commands displayed to an agent, logs or reports.
3. Build the approved Linux snapshot with the OIDC helper. Package the exact
   tested Git revision with `bin/package.py --cloud-url` using the staging
   origin. Record the commit SHA, bundle SHA-256 and snapshot/build ID. Install
   the prepared ZIP in the authorized **personal** scope; the source install
   by itself is not the prepared bundle. Do not include a static worker token,
   credentials, or account state in the ZIP, blueprint, or VM image.
4. Open **VM A**, a fresh session owned by the authorized test user. Ask Devin
   only to call `codex_auth_status` and explain the result. An intentionally
   empty test vault must report `authorize_once` without any login being run.
   Record whether the client recognized the difference between vault setup and
   user authorization without being told the expected action. For the
   negative case, have an already authorized test operator configure a second
   isolated staging instance with a deliberate requesting-user mismatch; with
   that instance the same tool must report `UNAUTHORIZED`, not request login.
   Prefer dummy identities and staging configuration over involving another
   personal account. If the negative test is unavailable, record it as pending.
5. Seed a dummy login record as the staging operator, with the secret/key
   remaining entirely inside that test environment. Do not run device login.
   Verify VM A now reports `reuse_existing_login` and its revision, then end
   that VM. Advance the dummy fixture's persisted revision through the staging
   operator without copying any VM file. Start **VM B**, a different fresh
   session with the same snapshot and plugin. Call `codex_auth_status` only.
   Expect the updated revision, `reuse_existing_login`, no login request, and
   `live_access_verified: false`. Tear down the dedicated staging state and
   both sessions when the approved test is complete.
6. Record results per VM (platform/mode, exact revision, build, outcome and
   actionable error code). Report **failed** or **blocked** separately from
   **not run**. Do not include command environment dumps or signed tokens.

`CONFIG` confirms tool invocation but not vault reachability;
`IDENTITY_UNAVAILABLE` concerns the VM's workload identity; and
`VAULT_UNREACHABLE` is a route/TLS problem. A successful status-only test
confirms connection and access to shared vault metadata only. It does **not**
verify actual token renewal, live model access, billing, Windows, or
cross-VM Codex thread history. A separate, explicitly approved live acceptance
requires a trusted private runner and a controlled read-only Codex turn. Do not
promote the marketplace draft on the basis of staging or status alone.

References: [Devin workload identity](https://docs.devin.ai/product-guides/oidc),
[environment blueprints](https://docs.devin.ai/onboard-devin/environment/blueprints),
and [VPN setup](https://docs.devin.ai/onboard-devin/vpn).
