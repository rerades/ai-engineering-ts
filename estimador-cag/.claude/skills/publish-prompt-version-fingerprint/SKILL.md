---
name: publish-prompt-version-fingerprint
description: Use when publishing a prompt version or its fingerprint.
category: dev-tooling
---

# Publish a prompt version and its fingerprint

Never edit a published prompt folder. Copy the previous version (`cp -r v2 v3`), change only the copy, then add its fingerprint to `PUBLISHED` in `tests/prompts/templates.test.ts`.

- The `fingerprint(version)` helper in that test is a local const, not exported, so you cannot import it. To get the value, run `scripts/print-fingerprint.sh vN` from the repo root. It copies the test with its imports rewritten to absolute paths, appends a print call, and prints the hash.
- Then run `node --test` and `pnpm typecheck`. Both must pass before the commit.
- Any README example that shows a `prompt_hash` must use the real hash from `renderEstimationPrompt(request, version).hash`, not an invented value.
