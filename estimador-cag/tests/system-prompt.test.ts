import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { buildSystemPrompt } from "../app/services/llm-service.ts";

test("el system prompt coincide byte a byte con el de la versión Python", async () => {
  const golden = await readFile(new URL("golden/system-prompt.md", import.meta.url), "utf8");
  assert.equal(buildSystemPrompt(), golden);
});
