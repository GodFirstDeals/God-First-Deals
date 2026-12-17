import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const sql = readFileSync(
  new URL("../supabase/migrations/20261215220036_independent_fresh_publication_guard.sql", import.meta.url),
  "utf8"
);

test("publication guard is installed as a BEFORE UPDATE trigger", () => {
  assert.match(sql, /create trigger products_fresh_publication_guard\s+before update of status on public\.products/i);
  assert.match(sql, /execute function public\.enforce_fresh_publication_evidence\(\)/i);
});

test("guard independently checks current advertiser and affiliate authorisation", () => {
  assert.match(sql, /affiliate_program_terms/i);
  assert.match(sql, /affiliate_program_service_areas/i);
  assert.match(sql, /aa\.status = 'active'/i);
  assert.match(sql, /o\.link_validation_status = 'valid'/i);
  assert.match(sql, /o\.link_validated_at >= v_now - interval '24 hours'/i);
});

test("guard enforces seller quality, marketplace badges and recent source evidence", () => {
  assert.match(sql, /pse\.rating >= 4\.0/i);
  assert.match(sql, /pse\.review_count >= 50/i);
  assert.match(sql, /pse\.seller_positive_rating >= 85/i);
  assert.match(sql, /pse\.seller_months_selling >= 6/i);
  assert.match(sql, /'official store','verified seller'/i);
  assert.match(sql, /'top brand','choice'/i);
  assert.match(sql, /pse\.observed_at >= v_now - interval '30 days'/i);
});

test("guard requires fresh country, price, image and description evidence", () => {
  assert.match(sql, /ce\.observed_at >= v_now - interval '24 hours'/i);
  assert.match(sql, /ph\.observed_at >= v_now - interval '6 hours'/i);
  assert.match(sql, /pie\.observed_at >= v_now - interval '90 days'/i);
  assert.match(sql, /de\.observed_at >= v_now - interval '90 days'/i);
});

test("guard fails closed when no country offer passes", () => {
  assert.match(sql, /if not v_has_publishable_country then\s+raise exception 'Publication blocked:/i);
});
