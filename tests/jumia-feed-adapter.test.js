import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareJumiaFeedBatch } from "../src/lib/autobot/jumia-feed-adapter.js";

const NOW = Date.parse("2026-12-10T12:00:00.000Z");

/** @returns {any} */
function validFeed(overrides = {}) {
  return {
    schema_version: 1,
    network: "jumia",
    country_code: "NG",
    generated_at: "2026-12-10T11:55:00.000Z",
    feed_url: "https://partner.example/jumia/feed.json",
    records: [{
      external_product_id: "JUM-123",
      title: "USB-C charger",
      category: "Consumer Electronics",
      description: "A USB-C charger supplied in the partner feed.",
      product_url: "https://www.jumia.com.ng/product/123",
      affiliate_url: "https://jmia.io/abc123",
      price: 12500,
      list_price: 15000,
      currency: "NGN",
      availability: "in_stock",
      image_urls: ["https://cdn.example/charger.jpg"],
      rating: 4.7,
      review_count: 250,
      seller_positive_rating: 96,
      seller_months_selling: 20,
      seller_badges: ["Official Store"],
      badge_check_available: true,
    }],
    ...overrides,
  };
}

test("prepares a valid Nigerian Jumia partner feed without claiming verification", () => {
  const result = prepareJumiaFeedBatch(validFeed(), { now: NOW });
  assert.equal(result.accepted, true);
  assert.equal(result.preparedCount, 1);
  assert.equal(result.rejectedCount, 0);
  assert.equal(result.records[0].price.verificationStatus, "unverified");
  assert.equal(result.records[0].seller.verificationStatus, "unverified");
  assert.equal(result.records[0].affiliateLinkStatus, "unchecked");
  assert.equal(result.records[0].images[0].authorizationStatus, "unknown");
  assert.equal(result.writesPerformed, false);
  assert.equal(result.publicationEnabled, false);
});

test("rejects a feed from an unsupported country rather than guessing currency", () => {
  const result = prepareJumiaFeedBatch(validFeed({ country_code: "GH" }), { now: NOW });
  assert.equal(result.accepted, false);
  assert.match((result.errors ?? []).join(" "), /does not yet support/);
});

test("rejects stale feed timestamps older than six hours", () => {
  const result = prepareJumiaFeedBatch(validFeed({ generated_at: "2026-12-10T05:59:00.000Z" }), { now: NOW });
  assert.equal(result.accepted, false);
  assert.match((result.errors ?? []).join(" "), /older than six hours/);
});

test("rejects a future feed timestamp", () => {
  const result = prepareJumiaFeedBatch(validFeed({ generated_at: "2026-12-10T12:10:00.000Z" }), { now: NOW });
  assert.equal(result.accepted, false);
  assert.match((result.errors ?? []).join(" "), /future/);
});

test("rejects non-HTTPS feed and product URLs", () => {
  const badFeed = validFeed({ feed_url: "http://partner.example/feed.json" });
  assert.equal(prepareJumiaFeedBatch(badFeed, { now: NOW }).accepted, false);
  const badProduct = validFeed();
  badProduct.records[0].product_url = "http://www.jumia.com.ng/product/123";
  const result = prepareJumiaFeedBatch(badProduct, { now: NOW });
  assert.equal(result.preparedCount, 0);
  assert.match((result.rejected?.[0]?.errors ?? []).join(" "), /product_url must be HTTPS/);
});

test("rejects invalid currency and malformed prices", () => {
  const feed = validFeed();
  feed.records[0].currency = "USD";
  feed.records[0].price = -1;
  const result = prepareJumiaFeedBatch(feed, { now: NOW });
  assert.equal(result.preparedCount, 0);
  assert.match((result.rejected?.[0]?.errors ?? []).join(" "), /currency/);
  assert.match((result.rejected?.[0]?.errors ?? []).join(" "), /positive number/);
});

test("rejects list prices below the current price", () => {
  const feed = validFeed();
  feed.records[0].list_price = 100;
  const result = prepareJumiaFeedBatch(feed, { now: NOW });
  assert.match((result.rejected?.[0]?.errors ?? []).join(" "), /cannot be lower/);
});

test("rejects duplicate external product IDs in one feed", () => {
  const feed = validFeed();
  feed.records.push({ ...feed.records[0] });
  const result = prepareJumiaFeedBatch(feed, { now: NOW });
  assert.equal(result.preparedCount, 1);
  assert.match((result.rejected?.[0]?.errors ?? []).join(" "), /Duplicate/);
});

test("does not accept malformed rows", () => {
  const feed = validFeed();
  feed.records.push(null);
  const result = prepareJumiaFeedBatch(feed, { now: NOW });
  assert.equal(result.preparedCount, 1);
  assert.equal(result.rejectedCount, 1);
});

test("does not promote unknown availability or image authorization", () => {
  const feed = validFeed();
  feed.records[0].availability = "ships-tomorrow";
  feed.records[0].image_urls = ["https://cdn.example/charger.jpg"];
  const result = prepareJumiaFeedBatch(feed, { now: NOW });
  assert.equal(result.records[0].availability, "unknown");
  assert.equal(result.records[0].images[0].authorizationStatus, "unknown");
});

test("rejects an old per-record price observation even when the feed envelope is recent", () => {
  const feed = validFeed();
  feed.records[0].observed_at = "2026-12-10T05:00:00.000Z";
  const result = prepareJumiaFeedBatch(feed, { now: NOW });
  assert.equal(result.preparedCount, 0);
  assert.match((result.rejected?.[0]?.errors ?? []).join(" "), /older than six hours/);
});

test("rejects missing affiliate URLs and missing product identity", () => {
  const feed = validFeed();
  feed.records[0].affiliate_url = "";
  feed.records[0].external_product_id = "";
  const result = prepareJumiaFeedBatch(feed, { now: NOW });
  assert.equal(result.preparedCount, 0);
  assert.match((result.rejected?.[0]?.errors ?? []).join(" "), /affiliate_url/);
  assert.match((result.rejected?.[0]?.errors ?? []).join(" "), /external_product_id/);
});

test("accepts a feed with optional seller evidence absent but leaves it unverified", () => {
  const feed = validFeed();
  delete feed.records[0].seller_badges;
  delete feed.records[0].rating;
  delete feed.records[0].seller_positive_rating;
  const result = prepareJumiaFeedBatch(feed, { now: NOW });
  assert.equal(result.preparedCount, 1);
  assert.equal(result.records[0].seller.rating, null);
  assert.deepEqual(result.records[0].seller.badges, []);
  assert.equal(result.records[0].seller.verificationStatus, "unverified");
});

test("canonicalises recognised categories and holds unknown categories", () => {
  const recognised = prepareJumiaFeedBatch(validFeed(), { now: NOW });
  assert.equal(recognised.records[0].category, "consumer-electronics");

  const feed = validFeed();
  feed.records[0].category = "miscellaneous";
  const held = prepareJumiaFeedBatch(feed, { now: NOW });
  assert.equal(held.preparedCount, 0);
  assert.match((held.rejected?.[0]?.errors ?? []).join(" "), /approved category catalogue/);
});
