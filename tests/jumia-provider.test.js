import test from "node:test";
import assert from "node:assert/strict";
import { createJumiaFeedProvider } from "../src/lib/autobot/connectors/jumia-provider.js";

const NOW = "2026-12-10T12:00:00.000Z";
function feed(overrides = {}) {
  return {
    schema_version: 1,
    network: "jumia",
    country_code: "NG",
    generated_at: "2026-12-10T11:55:00.000Z",
    feed_url: "https://approved.example/partner-feed.json",
    records: [{
      external_product_id: "JUM-1",
      title: "Test item",
      category: "Consumer Electronics",
      description: "Feed-supplied description; not yet independently verified.",
      product_url: "https://www.jumia.com.ng/item/1",
      affiliate_url: "https://jmia.io/example",
      price: 10000,
      currency: "NGN",
      availability: "in_stock",
      image_urls: ["https://cdn.example/item.jpg"],
      rating: 4.5,
      review_count: 100,
      seller_positive_rating: 95,
      seller_months_selling: 12,
      seller_badges: ["Official Store"],
      badge_check_available: true,
    }],
    ...overrides,
  };
}
function config(overrides = {}) {
  return {
    feedUrl: "https://approved.example/partner-feed.json",
    countryCode: "NG",
    programId: "program-1",
    accountId: "account-1",
    connectorId: "connector-1",
    authorisationStatus: "approved",
    accessMode: "feed",
    async fetchFeed() { return feed(); },
    async validateAffiliateLink() { return { valid: true, url: "https://jmia.io/validated" }; },
    async refreshOffer(offer) {
      return { verified: true, price: offer.price, currency: offer.currency, evidenceUrl: "https://approved.example/price", observedAt: NOW };
    },
    ...overrides,
  };
}

test("constructs a provider only with explicit approved feed access and identifiers", () => {
  const provider = createJumiaFeedProvider(config());
  assert.equal(provider.name, "jumia");
  assert.equal(provider.accessMode, "feed");
  assert.equal(provider.authorisationStatus, "approved");
  assert.equal(provider.connectorId, "connector-1");
});

test("refuses unapproved or incomplete connector configuration", () => {
  assert.throws(() => createJumiaFeedProvider(config({ authorisationStatus: "pending" })), /explicitly approved/);
  assert.throws(() => createJumiaFeedProvider(config({ feedUrl: "http://approved.example/feed" })), /HTTPS/);
  assert.throws(() => createJumiaFeedProvider(config({ accountId: "" })), /account ID/);
});

test("yields parser output while keeping marketplace evidence unverified", async () => {
  const provider = createJumiaFeedProvider(config());
  const rows = [];
  for await (const row of provider.discoverProducts({ limit: 50, now: NOW })) rows.push(row);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].externalProductId, "JUM-1");
  assert.equal(rows[0].price.verificationStatus, "unverified");
  assert.equal(rows[0].seller.verificationStatus, "unverified");
  assert.equal(rows[0].images[0].authorizationStatus, "unknown");
});

test("rejects a response served from a different URL than the approved feed endpoint", async () => {
  const provider = createJumiaFeedProvider(config({
    async fetchFeed() { return feed({ feed_url: "https://other.example/feed.json" }); },
  }));
  await assert.rejects(async () => {
    for await (const ignored of provider.discoverProducts({ limit: 50, now: NOW })) void ignored;
  }, /does not exactly match/);
});

test("rejects a feed whose country differs from connector configuration", async () => {
  const provider = createJumiaFeedProvider(config({
    countryCode: "NG",
    async fetchFeed() { return feed({ country_code: "GH" }); },
  }));
  await assert.rejects(async () => {
    for await (const ignored of provider.discoverProducts({ limit: 50, now: NOW })) void ignored;
  }, /country|currency/i);
});

test("delegates affiliate validation and price refresh to injected approved clients", async () => {
  let affiliateCalled = false;
  let refreshCalled = false;
  const provider = createJumiaFeedProvider(config({
    async validateAffiliateLink(candidate, context) {
      affiliateCalled = candidate.externalProductId === "JUM-1" && context.accountId === "account-1";
      return { valid: true, url: "https://jmia.io/verified" };
    },
    async refreshOffer(offer, context) {
      refreshCalled = offer.id === "offer-1" && context.countryCode === "NG";
      return { verified: true, price: 10, currency: "NGN", evidenceUrl: "https://approved.example/price", observedAt: NOW };
    },
  }));
  const affiliate = await provider.validateAffiliateLink({ externalProductId: "JUM-1" });
  const price = await provider.refreshOffer({ id: "offer-1" }, { now: NOW });
  assert.equal(affiliate.valid, true);
  assert.equal(price.verified, true);
  assert.equal(affiliateCalled, true);
  assert.equal(refreshCalled, true);
});
