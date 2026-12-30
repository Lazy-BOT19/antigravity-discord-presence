#!/bin/sh
set -eu

find_node() {
  if [ -n "${ANTIGRAVITY_NODE_BIN:-}" ] && [ -x "${ANTIGRAVITY_NODE_BIN}" ]; then
    printf '%s\n' "${ANTIGRAVITY_NODE_BIN}"
    return 0
  fi

  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi

  for candidate in \
    /opt/homebrew/bin/node \
    /usr/local/bin/node \
    "${HOME:-}/.volta/bin/node" \
    "${HOME:-}/.asdf/shims/node" \
    "${HOME:-}/.local/share/mise/shims/node" \
    /usr/bin/node; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done

  if [ -n "${HOME:-}" ] && [ -d "${HOME}/.nvm/versions/node" ]; then
    best=""
    for candidate in "${HOME}/.nvm/versions/node"/*/bin/node; do
      if [ -x "$candidate" ]; then
        best="$candidate"
      fi
    done
    if [ -n "$best" ]; then
      printf '%s\n' "$best"
      return 0
    fi
  fi

  return 1
}

NODE_BIN="$(find_node || true)"
if [ -z "$NODE_BIN" ]; then
  printf 'antigravity-discord-presence: node executable not found in PATH or standard locations\n' >&2
  exit 127
fi

exec "$NODE_BIN" "$@"
