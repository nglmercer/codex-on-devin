# Devin Cloud persistence: secrets, snapshots and OIDC

Reviewed on December 11, 2026 against installed Devin CLI 3000.17.16 documentation
and official pages. This research did not build snapshots, launch VMs, or read,
create or replace live secrets.

## Findings

Devin supports persistent configuration writes with appropriate permissions.
A native backend equivalent to this vault has **not been demonstrated** for
saving renewed personal Codex credentials, reading the latest revision from a
second VM, and excluding concurrent consumers.

The external vault is the current implementation. These findings do not prove
that every possible native Devin storage adapter is impossible.

| Mechanism | Documented write behavior | Implication for Codex authentication |
| --- | --- | --- |
| Session snapshot | Each session starts from a fresh copy; changes do not write back | Renewing auth.json in one VM does not update the next VM's image |
| Blueprint and build | CLI can replace blueprint YAML and build a new image | Suitable for installing tools; not a save operation for an active session's filesystem |
| `devin cloud drs secret-create` | Creates organization secrets, requires permission, and rejects an existing name | Not an upsert of the latest personal credential cache |
| Personal secrets | Persistent personal scope with UI management | A worker-accessible write API and concurrency contract remain unverified |
| `${PLUGIN_DATA}` | Writable per-plugin storage that survives updates | Inspected documentation does not guarantee shared bytes across distinct Cloud VMs |
| Session OIDC | Renewable identity token for workload access | Can authenticate workers without copied vault tokens; does not store ChatGPT credentials |

The public API v3 index lists organization-secret creation, listing and deletion.
No published contract was found for atomic replacement of a personal secret
with revision checks and a lease. UI editing does not establish that API contract.
Private endpoints and account-specific permissions were not tested.

## Reproduce the local documentation check

These help commands require no credential values:

```bash
devin cloud drs --help
devin cloud drs secret-create --help
devin cloud drs blueprint-write --help
devin cloud drs build --help
```

The inspected installation includes:

- `share/devin/docs/reference/commands.mdx`: organization-secret scope,
  permissions, duplicate-name rejection, blueprint writing and builds.
- `share/devin/docs/extensibility/plugins/overview.mdx`: Agent Plugins
  `${PLUGIN_DATA}` behavior and persistence across plugin updates.

No `secret-create` call against a live account was needed to distinguish
creation from updating an existing value.

## Requirements for a native storage adapter

Before claiming that a Devin-native backend replaces the vault, demonstrate:

1. A worker can update state at strictly personal scope, without sharing the
   subscription with an organization.
2. A new VM reads the latest revision after a real Codex token renewal, rather
   than loading the snapshot's original copy.
3. Consumers have effective mutual exclusion and stale-write rejection.
4. A crash after token refresh has a defined recovery procedure, without
   automatically reclaiming a possibly active worker's lease.
5. The user's actual plan and permissions support the contract, verified on two VMs.

Versioned secret names could preserve values, but do not establish which revision
is authoritative or provide a lease. Delete-and-create replacement is not
atomic. A directory's description as persistent does not establish cross-VM
sharing or concurrency guarantees.

## Implementation decision

Keep one writable vault for account state and leases. Blueprints preinstall
Codex and the identity helper. A prepared personal Cloud distribution uses
Devin OIDC to authenticate workers, eliminating manual worker-token entry in
that distribution. Static personal connections remain an alternative for
installations without OIDC.

The OIDC path is implemented with simulated-identity coverage; real Cloud
acceptance is still pending. See [Cloud onboarding](hybrid-onboarding.md).
Do not store auth.json in source control, assume refresh writes survive because
of a snapshot, or treat workload identity as ChatGPT authorization.

## Official references

- [CLI commands](https://docs.devin.ai/cli/reference/commands)
- [Plugin formats and storage conventions](https://docs.devin.ai/cli/extensibility/plugins/overview)
- [Blueprint lifecycle](https://docs.devin.ai/onboard-devin/environment/blueprints)
- [Blueprint reference](https://docs.devin.ai/onboard-devin/environment/blueprint-reference)
- [Secrets](https://docs.devin.ai/product-guides/secrets)
- [Workload identity](https://docs.devin.ai/product-guides/oidc)
- [Public API index](https://docs.devin.ai/_llms/en/api.txt)
