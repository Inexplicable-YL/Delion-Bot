#!/bin/sh

IFS= read -r node_version < .node-version
node_dir="$PWD/.tools/node-v${node_version}-win-x64"
pnpm_dir="$PWD/.tools/package-manager/node_modules/@pnpm/exe.win32-x64"

if [ -f "$node_dir/node.exe" ]; then
  export PATH="$node_dir:$PATH"
fi
if [ -f "$pnpm_dir/pnpm.exe" ]; then
  export PATH="$pnpm_dir:$PATH"
fi

if ! command -v node >/dev/null 2>&1 || ! command -v "$1" >/dev/null 2>&1; then
  printf 'Git hooks need Node.js and pnpm. Add them to PATH or install the local tools described in README.md.\n' >&2
  exit 127
fi

exec "$@"
