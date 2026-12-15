// @ts-nocheck
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildAutobotCataloguePayload } from "../src/lib/autobot/catalogue-payload.js";

const now = Date.parse("2026-12-15T12:00:00.000Z");
const iso = (offset) => new Date(now + offset).toISOString();

function fixture() {
  const imageUrl = "https://images.example.test/item.jpg";
  const sourceUrl = "https://feed.example.test/catalogue";
  const productUrl = "https://market.example.test/item/123";
  const descriptionText = "Verified product description.";
  const candidate = {
    network: "testnetwork",
    externalProductId: "item-123",
    title: "Example Product",
    productUrl,
    countryCode: "NG",
    seller: {
      rating: 4.5, reviewCount: 100, positiveRating: 95, monthsSelling: 12,
      badges: [], badgeCheckAvailable: false,
    },
    price: { amount: 1000, currency: "NGN", observedAt: iso(-60 * 60 * 1000) },
    images: [{ url: imageUrl }],
    sourceEvidence: { sourceUrl, observedAt: iso(-60 * 60 * 1000) },
  };
  const evidence = {
    product: {
      verified: true, rating: 4.5, reviewCount: 100, sellerPositiveRating: 95,
      sellerMonthsSelling: 12, sellerBadges: [], badgeCheckAvailable: false,
      badgeCapabilityVerified: true, sourceName: "Verified marketplace feed",
      sourceUrl, observedAt: iso(-60 * 60 * 1000), verifiedAt: iso(-55 * 60 * 1000),
      expiresAt: iso(90 * 24 * 60 * 60 * 1000),
    },
    country: {
      verified: true, inStock: true, deliverable: true, taxStatus: "not_applicable",
      importStatus: "not_applicable", sourceName: "Country delivery source",
      sourceUrl: "https://market.example.test/delivery", observedAt: iso(-30 * 60 * 1000),
      verifiedAt: iso(-25 * 60 * 1000), expiresAt: iso(24 * 60 * 60 * 1000),
    },
    description: {
      verified: true, text: descriptionText, locale: "en-NG",
      sourceName: "Marketplace description", sourceUrl: productUrl,
      observedAt: iso(-60 * 60 * 1000), verifiedAt: iso(-55 * 60 * 1000),
      expiresAt: iso(90 * 24 * 60 * 60 * 1000),
    },
    images: [{
      url: imageUrl, verified: true, authorized: true, relevant: true, valid: true,
      altText: "Example product", position: 0, sourceName: "Marketplace image",
      sourceUrl: productUrl, attributionText: "Marketplace image attribution",
      observedAt: iso(-60 * 60 * 1000), verifiedAt: iso(-55 * 60 * 1000),
      expiresAt: iso(90 * 24 * 60 * 60 * 1000),
    }],
    priceHistory: [
      { price: 1500, currency: "NGN", observedAt: iso(-3 * 24 * 60 * 60 * 1000), verified: true, evidenceUrl: "https://prices.example.test/1", verifiedAt: iso(-3 * 24 * 60 * 60 * 1000) },
      { price: 1300, currency: "NGN", observedAt: iso(-2 * 24 * 60 * 60 * 1000), verified: true, evidenceUrl: "https://prices.example.test/2", verifiedAt: iso(-2 * 24 * 60 * 60 * 1000) },
      { price: 1000, currency: "NGN", observedAt: iso(-60 * 60 * 1000), verified: true, evidenceUrl: "https://prices.example.test/3", verifiedAt: iso(-55 * 60 * 1000), expiresAt: iso(6 * 60 * 60 * 1000) },
    ],
  };
  const affiliate = {
    valid: true, url: "https://affiliate.example.test/track/123",
    validatedAt: iso(-5 * 60 * 1000), httpStatus: 200,
    finalUrl: "https://market.example.test/item/123",
  };
  const destinationCountry = { code: "NG", currency: "NGN", locale: "en-NG" };
  return { candidate, affiliate, evidence, destinationCountry };
}

test("builds a database-compatible payload only from complete verified evidence", () => {
  const payload = buildAutobotCataloguePayload({ ...fixture(), now });
  assert.equal(payload.product.reference_url, "https://market.example.test/item/123");
  assert.equal(payload.offer.country_code, "NG");
  assert.equal(payload.offer.currency_code, "NGN");
  assert.equal(payload.source_evidence.verification_status, "verified");
  assert.equal(payload.images[0].authorization_status, "authorized");
  assert.equal(payload.price_history.length, 3);
  assert.equal(
    payload.description_evidence.description_hash,
    createHash("md5").update("Verified product description.", "utf8").digest("hex")
  );
});

test("rejects unverified image usage rights", () => {
  const data = fixture();
  data.evidence.images[0].authorized = false;
  assert.throws(() => buildAutobotCataloguePayload({ ...data, now }), /authorisation/i);
});

test("rejects an affiliate link that is stale or not successfully validated", () => {
  const data = fixture();
  data.affiliate.validatedAt = iso(-25 * 60 * 60 * 1000);
  assert.throws(() => buildAutobotCataloguePayload({ ...data, now }), /stale/i);
});

test("rejects mismatched destination currency and current price history", () => {
  const data = fixture();
  data.destinationCountry.currency = "USD";
  assert.throws(() => buildAutobotCataloguePayload({ ...data, now }), /price and currency/i);

  const second = fixture();
  second.evidence.priceHistory[2].price = 900;
  assert.throws(() => buildAutobotCataloguePayload({ ...second, now }), /current candidate price/i);
});

test("requires Jumia seller badge and verified product identity", () => {
  const data = fixture();
  data.candidate.network = "jumia";
  assert.throws(() => buildAutobotCataloguePayload({ ...data, now }), /recognised seller badge/i);
});
