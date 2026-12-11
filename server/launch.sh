#!/usr/bin/env bash
set -euo pipefail
plugin_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
if ! command -v node >/dev/null 2>&1; then
  for node_binary in "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node; do
    if [[ -x "$node_binary" ]]; then export PATH="$(dirname -- "$node_binary"):$PATH"; break; fi
  done
fi
if ! command -v node >/dev/null 2>&1 || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
  echo 'codex-on-devin requires Node.js 22 or later on the session machine.' >&2
  exit 1
fi
exec node "$plugin_root/server/server.mjs"
