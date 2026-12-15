import { test } from "node:test";
import assert from "node:assert/strict";
import { validateProduct } from "../src/lib/autobot/validation.js";

const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const recent = "2026-12-10T08:00:00.000Z";
const verifiedAt = "2026-12-10T08:01:00.000Z";

/** @returns {any} */
function validProduct() {
  return {
    sourceActive: true,
    advertiserCountryApproved: true,
    affiliateProgramTerms: {
      verified: true,
      sourceUrl: "https://shop.example/affiliate-terms",
      reviewedAt: verifiedAt,
      expiresAt: null,
      serviceableCountryCodes: ["NG"],
    },
    productMatchStatus: "matched",
    productMatchVerifiedAt: verifiedAt,
    network: "jumia",
    rating: 4.6,
    reviewCount: 150,
    sellerPositiveRating: 96,
    sellerMonthsSelling: 18,
    badgeCapabilityVerified: true,
    badgeCheckAvailable: true,
    trustBadges: ["Official Store"],
    currentPrice: 80,
    currency: "NGN",
    claimedDiscountPercent: 10,
    priceHistory: [
      { price: 100, currency: "NGN", verified: true, observedAt: "2026-12-09T08:00:00.000Z", verifiedAt, evidenceUrl: "https://shop.example/price-1" },
      { price: 90, currency: "NGN", verified: true, observedAt: "2026-12-09T20:00:00.000Z", verifiedAt, evidenceUrl: "https://shop.example/price-2" },
      { price: 80, currency: "NGN", verified: true, observedAt: recent, verifiedAt, evidenceUrl: "https://shop.example/price-current" },
    ],
    countryOffers: [{
      countryCode: "NG", verified: true, verifiedAt, expiresAt: null,
      evidenceUrl: "https://shop.example/delivery", inStock: true,
      deliverable: true, taxImportVerified: true, price: 80, currency: "NGN",
    }],
    images: [{
      url: "https://cdn.example/product.jpg", verified: true, relevant: true,
      authorized: true, attributionText: "Marketplace product image",
      verifiedAt, expiresAt: null, evidenceUrl: "https://shop.example/image-source",
    }],
    description: "Description based only on verified product facts.",
    descriptionVerified: true,
    descriptionEvidenceFresh: true,
    descriptionEvidenceUrl: "https://shop.example/product",
    affiliateUrl: "https://affiliate.example/tracking",
    affiliateLinkVerified: true,
    affiliateAccountActive: true,
    affiliateProgramActive: true,
  };
}

function expectFailure(product, gate) {
  const report = validateProduct(product, "NG", { now: NOW });
  assert.equal(report.checks.find((item) => item.gate === gate)?.passed, false);
  assert.equal(report.eligible, false);
  assert.ok(report.failures.some((item) => item.gate === gate));
}

test("approves only a product whose complete evidence set passes", () => {
  const report = validateProduct(validProduct(), "NG", { now: NOW });
  assert.equal(report.eligible, true);
  assert.equal(report.status, "approved_for_publication_review");
  assert.equal(report.failures.length, 0);
});

test("holds missing or below-threshold product ratings", () => {
  const product = validProduct();
  product.rating = undefined;
  expectFailure(product, "product_rating");
});

test("holds fewer than 50 reviews", () => {
  const product = validProduct();
  product.reviewCount = 49;
  expectFailure(product, "review_count");
});

test("holds missing seller ratings", () => {
  const product = validProduct();
  product.sellerPositiveRating = null;
  expectFailure(product, "seller_rating");
});

test("holds sellers with less than six months history", () => {
  const product = validProduct();
  product.sellerMonthsSelling = 5;
  expectFailure(product, "seller_history");
});

test("holds products without an accepted trust badge", () => {
  const product = validProduct();
  product.trustBadges = ["Popular"];
  expectFailure(product, "trust_badge");
});

test("holds price evidence when fewer than two comparable observations exist", () => {
  const product = validProduct();
  product.priceHistory = [product.priceHistory[2]];
  expectFailure(product, "genuine_price");
});

test("holds when the newest price observation is stale", () => {
  const product = validProduct();
  product.priceHistory[2].observedAt = "2026-12-10T05:59:00.000Z";
  expectFailure(product, "genuine_price");
});

test("holds when a newer rejected price observation supersedes older verified prices", () => {
  const product = validProduct();
  product.priceHistory.push({
    price: 80, currency: "NGN", verified: false,
    observedAt: "2026-12-10T11:30:00.000Z",
    verifiedAt: null, evidenceUrl: "",
  });
  expectFailure(product, "genuine_price");
});

test("holds when current price differs from the latest verified observation", () => {
  const product = validProduct();
  product.currentPrice = 79;
  expectFailure(product, "genuine_price");
});

test("holds unsupported discounts", () => {
  const product = validProduct();
  product.claimedDiscountPercent = 40;
  expectFailure(product, "genuine_price");
});

test("holds country offers without tax and import verification", () => {
  const product = validProduct();
  product.countryOffers[0].taxImportVerified = false;
  expectFailure(product, "stock_and_delivery");
});

test("holds a country offer with unknown delivery status", () => {
  const product = validProduct();
  product.countryOffers[0].deliverable = false;
  expectFailure(product, "stock_and_delivery");
});

test("requires at least one image but permits unrelated extra images to be excluded", () => {
  const product = validProduct();
  product.images.push({ url: "https://cdn.example/other.jpg", verified: false });
  assert.equal(validateProduct(product, "NG", { now: NOW }).eligible, true);
});

test("holds image evidence without attribution", () => {
  const product = validProduct();
  product.images[0].attributionText = "";
  expectFailure(product, "product_images");
});

test("holds unverified descriptions", () => {
  const product = validProduct();
  product.descriptionVerified = false;
  expectFailure(product, "product_description");
});

test("holds invalid affiliate links", () => {
  const product = validProduct();
  product.affiliateLinkVerified = false;
  expectFailure(product, "affiliate_link");
});

test("holds affiliate links tied to paused accounts", () => {
  const product = validProduct();
  product.affiliateAccountActive = false;
  expectFailure(product, "affiliate_link");
});

test("holds country price and currency mismatches", () => {
  const product = validProduct();
  product.countryOffers[0].currency = "USD";
  expectFailure(product, "market_price");
});
