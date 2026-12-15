// @ts-nocheck
import test from "node:test";
import assert from "node:assert/strict";
import { runStagedCatalogueImportCycle } from "../src/lib/autobot/catalogue-import-cycle.js";

function mockStore(overrides = {}) {
  /** @type {{ claim: number, country: number, import: number, hold: Array<Record<string, any>> }} */
  const calls = { claim: 0, country: 0, import: 0, hold: [] };
  return {
    calls,
    async claimStagedCandidates() { calls.claim += 1; return []; },
    async getDestinationCountry() { calls.country += 1; return { code: "NG", currency: "NGN", locale: "en-NG" }; },
    async importStagedCandidate() { calls.import += 1; return { status: "published", product_id: "product-1" }; },
    async holdStagedCandidate(args) { calls.hold.push(args); },
    ...overrides,
  };
}

test("staged import orchestration is disabled by default and does not claim candidates", async () => {
  const store = mockStore();
  const result = await runStagedCatalogueImportCycle({
    store,
    buildEvidencePack: async () => { throw new Error("Should not run while disabled"); },
    now: "2026-12-15T12:00:00.000Z",
  });
  assert.equal(result.status, "disabled");
  assert.equal(result.publicationPerformed, false);
  assert.equal(store.calls.claim, 0);
});

test("incomplete evidence packs hold the claimed candidate with a reason", async () => {
  const store = mockStore({
    async claimStagedCandidates() {
      store.calls.claim += 1;
      return [{
        id: "stage-1",
        candidate_data: { countryCode: "NG" },
        affiliate_data: { url: "https://affiliate.example.test" },
      }];
    },
  });
  const result = await runStagedCatalogueImportCycle({
    store,
    publicationEnabled: true,
    buildEvidencePack: async () => { throw new Error("Country delivery evidence is missing."); },
    now: "2026-12-15T12:00:00.000Z",
  });
  assert.equal(result.claimed, 1);
  assert.equal(result.held, 1);
  assert.equal(store.calls.import, 0);
  assert.equal(store.calls.hold[0].stagingId, "stage-1");
  assert.match(store.calls.hold[0].reason, /delivery evidence/i);
});

test("empty queue produces no publication attempts", async () => {
  const store = mockStore();
  const result = await runStagedCatalogueImportCycle({
    store,
    publicationEnabled: true,
    buildEvidencePack: async () => ({}),
    now: "2026-12-15T12:00:00.000Z",
  });
  assert.equal(result.claimed, 0);
  assert.equal(result.published, 0);
  assert.equal(result.publicationPerformed, false);
  assert.equal(store.calls.import, 0);
});
