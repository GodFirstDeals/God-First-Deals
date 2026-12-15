import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const sql = readFileSync(
  new URL("../supabase/migrations/20261216090000_autobot_staging_claim_and_result_lifecycle.sql", import.meta.url),
  "utf8"
);

test("staging lifecycle supports explicit processing and terminal outcomes", () => {
  for (const status of ["draft", "held", "rejected", "processing", "published", "failed"]) {
    assert.match(sql, new RegExp("'" + status + "'"));
  }
  for (const column of ["product_id", "processing_started_at", "processed_at", "failure_reason", "attempt_count"]) {
    assert.match(sql, new RegExp("add column if not exists " + column));
  }
});

test("worker claims are service-role-only, bounded, and concurrency-safe", () => {
  assert.match(sql, /auth\.role\(\).*service_role/s);
  assert.match(sql, /p_limit < 1 or p_limit > 25/i);
  assert.match(sql, /for update skip locked/i);
  assert.match(sql, /attempt_count < 3/i);
  assert.match(sql, /interval '20 minutes'/i);
  assert.match(sql, /grant execute on function public\.claim_autobot_staging_batch\(integer\) to service_role/i);
  assert.match(sql, /from public, anon, authenticated/i);
});

test("successful staging completion requires a genuinely published product and matching evidence", () => {
  assert.match(sql, /v_product\.status <> 'published'/i);
  assert.match(sql, /v_product\.published_at is null/i);
  assert.match(sql, /e\.affiliate_program_id = v_stage\.program_id/i);
  assert.match(sql, /e\.external_product_id = v_stage\.external_product_id/i);
  assert.match(sql, /e\.verification_status = 'verified'/i);
});
