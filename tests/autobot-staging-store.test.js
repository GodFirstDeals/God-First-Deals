import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const store = readFileSync(new URL("../src/lib/autobot/supabase-store.js", import.meta.url), "utf8");
const scheduler = readFileSync(new URL("../src/lib/autobot/scheduler.js", import.meta.url), "utf8");

test("repeated marketplace feeds cannot reset a processing or published staging record", () => {
  assert.match(store, /select\("id,stage_status"\)/);
  assert.match(store, /!\["draft", "held"\]\.includes\(existing\.stage_status\)/);
  assert.match(store, /already " \+ existing\.stage_status/);
  assert.match(store, /\.in\("stage_status", \["draft", "held"\]\)/);
  assert.doesNotMatch(store, /\.upsert\(row/);
});

test("candidate idempotency is isolated by provider, programme, and account", () => {
  assert.match(scheduler, /\[provider\.name, provider\.programId, provider\.accountId, candidate\.externalProductId\]\.join\(":"\)/);
});
