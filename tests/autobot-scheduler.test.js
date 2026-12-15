import test from "node:test";
import assert from "node:assert/strict";
import { runSourcingCycle, runPriceRefresh } from "../src/lib/autobot/scheduler.js";

function makeProvider(overrides = {}) {
  return {
    name: "approved-test-marketplace",
    accessMode: "api",
    authorisationStatus: "approved",
    programId: "program-1",
    accountId: "account-1",
    async *discoverProducts() {
      yield { externalProductId: "item-1", title: "Sample" };
    },
    async validateAffiliateLink() {
      return { valid: true, url: "https://example.test/track" };
    },
    async refreshOffer(offer) {
      return { verified: true, price: 25, currency: offer.currency, evidenceUrl: "https://example.test/price" };
    },
    ...overrides,
  };
}

function makeStore() {
  const state = {
    /** @type {Array<Record<string, any>>} */ drafts: [],
    /** @type {Array<Record<string, any>>} */ prices: [],
    /** @type {Array<Record<string, any>>} */ jobs: [],
  };
  return {
    state,
    async beginJob(job) { const result = { id: "job-1", ...job }; state.jobs.push(result); return result; },
    async stageDraft(item) { state.drafts.push(item); return { created: true }; },
    async finishJob(id, report) { state.jobs.push({ id, report }); },
    async appendPriceObservation(item) { state.prices.push(item); },
  };
}

test("sourcing stages only drafts and reports a target shortfall", async () => {
  const store = makeStore();
  const report = await runSourcingCycle({
    provider: makeProvider(),
    store,
    validateCandidate: async () => ({ eligible: false, failures: ["rating"] }),
    targetCount: 2,
  });
  assert.equal(store.state.drafts.length, 1);
  assert.equal(store.state.drafts[0].publish, false);
  assert.equal(store.state.drafts[0].status, "draft");
  assert.equal(report.publicationPerformed, false);
  assert.equal(report.shortfall, 2);
});

test("refuses connectors without approved API or feed access", async () => {
  const store = makeStore();
  await assert.rejects(
    runSourcingCycle({
      provider: makeProvider({ accessMode: "scraping" }),
      store,
      validateCandidate: async () => ({ eligible: true }),
    }),
    /Only marketplace-authorised API or feed/
  );
});

test("price refresh appends verified immutable observations", async () => {
  const store = makeStore();
  const result = await runPriceRefresh({
    provider: makeProvider(),
    store,
    offers: [{ id: "offer-1", currency: "USD" }],
  });
  assert.equal(result.refreshed, 1);
  assert.equal(store.state.prices.length, 1);
  assert.equal(store.state.prices[0].price, 25);
});

test("rejects price observations with a mismatched currency", async () => {
  const store = makeStore();
  const provider = makeProvider({
    async refreshOffer() {
      return { verified: true, price: 25, currency: "EUR", evidenceUrl: "https://example.test/price" };
    },
  });
  const result = await runPriceRefresh({ provider, store, offers: [{ id: "offer-1", currency: "USD" }] });
  assert.equal(result.failed, 1);
  assert.equal(store.state.prices.length, 0);
});
