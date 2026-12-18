#!/usr/bin/env bash
# Usage: print-fingerprint.sh vN   (run from the repo root)
set -euo pipefail
V="${1:?version, e.g. v3}"
SCR="${SCRATCH:-/tmp/fp-scratch}"
mkdir -p "$SCR"
REPO="$(pwd)"
sed -e "s#\"\\.\\./\\.\\./app/#\"$REPO/app/#g" -e "s#from \"\\./#from \"$REPO/tests/prompts/#g" tests/prompts/templates.test.ts > "$SCR/fp.test.ts"
printf '\nconsole.log("FP", fingerprint("%s"));\n' "$V" >> "$SCR/fp.test.ts"
node "$SCR/fp.test.ts" 2>&1 | grep -o 'FP [0-9a-f]*' | cut -d' ' -f2
