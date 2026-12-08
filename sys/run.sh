#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ -x dist/coral ]; then
  exec dist/coral
fi
if ! command -v "${CORAL_CARGO:-cargo}" >/dev/null 2>&1; then
  echo "[coral] Building from source requires Rust 1.89+ and Cargo." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "[coral] Node.js 22.13+ and npm are required." >&2
  exit 1
fi
node -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || (major === 22 && minor < 13)) { console.error("Node.js 22.13+ is required."); process.exit(1); }'
if [ ! -d node_modules ]; then
  npm ci
fi
npm run build
exec dist/coral
