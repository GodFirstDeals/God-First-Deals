// @ts-nocheck
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSupabaseAutobotStore } from "../src/lib/autobot/supabase-store.js";

const migration = readFileSync(
  new URL("../supabase/migrations/20261215221431_autobot_atomic_staged_catalogue_import.sql", import.meta.url),
  "utf8"
);

test("atomic catalogue importer is restricted to the private service-role worker", () => {
  assert.match(migration, /auth\.jwt\(\)\s*->>\s*'role'.*service_role/s);
  assert.match(migration, /security definer/i);
  assert.match(migration, /set search_path to ''/i);
  assert.match(migration, /revoke all on function public\.import_autobot_staged_candidate\(uuid, jsonb\) from public, anon, authenticated/i);
  assert.match(migration, /grant execute on function public\.import_autobot_staged_candidate\(uuid, jsonb\) to service_role/i);
});

test("importer requires an approved connector, active programme/account and current country approval", () => {
  assert.match(migration, /authorization_status = 'approved'/i);
  assert.match(migration, /enabled = true/i);
  assert.match(migration, /status = 'active'/i);
  assert.match(migration, /affiliate_program_service_areas/i);
  assert.match(migration, /serviceable_country_codes/i);
  assert.match(migration, /interval '90 days'/i);
});

test("importer requires seller, image, description, country, affiliate and price evidence", () => {
  for (const fragment of [
    "rating",
    "review_count",
    "seller_positive_rating",
    "seller_months_selling",
    "official store",
    "top brand",
    "offer_country_evidence",
    "product_image_evidence",
    "product_description_evidence",
    "link_validation_http_status",
    "interval '24 hours'",
    "interval '6 hours'",
    "price_history",
    "md5(v_description)",
  ]) assert.ok(migration.toLowerCase().includes(fragment.toLowerCase()), "Missing gate: " + fragment);
});

test("importer prevents duplicate product identities and only publishes after evidence insertion", () => {
  assert.match(migration, /This marketplace product already exists/i);
  assert.ok(migration.indexOf("insert into public.product_description_evidence") < migration.indexOf("set status = 'published'"));
  assert.match(migration, /service_role_atomic_import_with_independent_publication_guard/);
  assert.match(migration, /exception when others then[\s\S]*stage_status = 'held'/i);
});

test("store calls only the restricted atomic import RPC and returns its result", async () => {
  const calls = [];
  const client = {
    rpc: async (name, args) => {
      calls.push({ name, args });
      return { data: { status: "held", reason: "Evidence incomplete" }, error: null };
    },
  };
  const store = createSupabaseAutobotStore({ client });
  const payload = { product: {}, offer: {} };
  const result = await store.importStagedCandidate({ stagingId: "stage-1", payload });

  assert.deepEqual(calls, [{
    name: "import_autobot_staged_candidate",
    args: { p_staging_id: "stage-1", p_payload: payload },
  }]);
  assert.equal(result.status, "held");
});

test("store rejects malformed staging import requests before RPC", async () => {
  const client = { rpc: async () => { throw new Error("RPC should not be called"); } };
  const store = createSupabaseAutobotStore({ client });
  await assert.rejects(
    store.importStagedCandidate({ stagingId: "", payload: {} }),
    /staging candidate ID is required/
  );
  await assert.rejects(
    store.importStagedCandidate({ stagingId: "stage-1", payload: [] }),
    /structured catalogue payload is required/
  );
});


test("publication log uses an action allowed by the existing database constraint", () => {
  const fix = readFileSync(
    new URL("../supabase/migrations/20261215221648_autobot_importer_publishing_log_action_fix.sql", import.meta.url),
    "utf8"
  );
  assert.match(fix, /'published'/);
  assert.doesNotMatch(fix, /'autobot_published'/);
});
