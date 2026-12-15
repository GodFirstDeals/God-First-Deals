import { test } from "node:test";
import assert from "node:assert/strict";
import { validateProduct } from "../src/lib/autobot/validation.js";

const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const VERIFIED_AT = "2026-12-10T07:00:00.000Z";

/** @returns {any} */
function validProduct() {
  return {
    sourceActive: true,
    advertiserCountryApproved: true,
    affiliateProgramTerms: {
      verified: true,
      sourceUrl: "https://shop.example/affiliate-terms",
      reviewedAt: VERIFIED_AT,
      expiresAt: null,
      serviceableCountryCodes: ["NG"],
    },
    productMatchStatus: "matched",
    productMatchVerifiedAt: VERIFIED_AT,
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
      {
        price: 100, currency: "NGN", verified: true,
        observedAt: "2026-12-08T08:00:00.000Z",
        verifiedAt: "2026-12-08T08:01:00.000Z",
        evidenceUrl: "https://shop.example/price-1",
      },
      {
        price: 90, currency: "NGN", verified: true,
        observedAt: "2026-12-09T08:00:00.000Z",
        verifiedAt: "2026-12-09T08:01:00.000Z",
        evidenceUrl: "https://shop.example/price-2",
      },
      {
        price: 80, currency: "NGN", verified: true,
        observedAt: "2026-12-10T11:00:00.000Z",
        verifiedAt: VERIFIED_AT,
        evidenceUrl: "https://shop.example/price-current",
      },
    ],
    countryOffers: [{
      countryCode: "NG",
      verified: true,
      verifiedAt: VERIFIED_AT,
      expiresAt: null,
      evidenceUrl: "https://shop.example/delivery",
      inStock: true,
      deliverable: true,
      taxImportVerified: true,
      price: 80,
      currency: "NGN",
    }],
    images: [{
      url: "https://cdn.example/product.jpg",
      verified: true,
      relevant: true,
      authorized: true,
      attributionText: "Marketplace product image",
      verifiedAt: VERIFIED_AT,
      expiresAt: null,
      evidenceUrl: "https://shop.example/image-source",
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

/** @param {any} product @param {string} gate */
function expectFailure(product, gate) {
  const report = validateProduct(product, "NG", { now: NOW });
  assert.equal(report.checks.find((item) => item.gate === gate)?.passed, false);
  assert.equal(report.eligible, false);
  assert.ok(report.failures.some((item) => item.gate === gate));
}

test("approves a product only when every evidence gate passes", () => {
  const report = validateProduct(validProduct(), "NG", { now: NOW });
  assert.equal(report.eligible, true);
  assert.equal(report.status, "approved_for_publication_review");
  assert.equal(report.failures.length, 0);
});

test("holds missing or below-threshold product ratings", () => {
  const product = validProduct();
  product.rating = undefined;
  expectFailure(product, "product_rating");
  product.rating = 3.9;
  expectFailure(product, "product_rating");
});

test("holds fewer than 50 reviews", () => {
  const product = validProduct();
  product.reviewCount = 49;
  expectFailure(product, "review_count");
});

test("holds sellers below the positive-rating threshold", () => {
  const product = validProduct();
  product.sellerPositiveRating = 84.9;
  expectFailure(product, "seller_rating");
});

test("holds sellers with less than six months of history", () => {
  const product = validProduct();
  product.sellerMonthsSelling = 5;
  expectFailure(product, "seller_history");
});

test("requires a recognised badge on a known badge-enabled marketplace", () => {
  const product = validProduct();
  product.trustBadges = ["Popular"];
  expectFailure(product, "trust_badge");
});

test("does not require a badge when verified source evidence says the marketplace has no badge check", () => {
  const product = validProduct();
  product.network = "other-network";
  product.badgeCheckAvailable = false;
  product.trustBadges = [];
  const report = validateProduct(product, "NG", { now: NOW });
  assert.equal(report.checks.find((item) => item.gate === "trust_badge")?.passed, true);
});

test("does not assume badge checking is unavailable when capability evidence is missing", () => {
  const product = validProduct();
  product.network = "other-network";
  product.badgeCheckAvailable = false;
  product.badgeCapabilityVerified = false;
  expectFailure(product, "trust_badge");
});

test("does not allow a known badge-enabled marketplace to bypass its badge requirement", () => {
  const product = validProduct();
  product.badgeCheckAvailable = false;
  product.trustBadges = [];
  expectFailure(product, "trust_badge");
});

test("uses earlier verified prices, excluding the current observation, as the discount baseline", () => {
  const product = validProduct();
  product.claimedDiscountPercent = 20;
  expectFailure(product, "genuine_price");
});

test("holds price history when fewer than two earlier comparable observations exist", () => {
  const product = validProduct();
  product.priceHistory = [product.priceHistory[1], product.priceHistory[2]];
  expectFailure(product, "genuine_price");
});

test("holds a stale current price observation", () => {
  const product = validProduct();
  product.priceHistory[2].observedAt = "2026-12-10T05:59:00.000Z";
  expectFailure(product, "genuine_price");
});

test("holds when a newer unverified price observation supersedes older verified prices", () => {
  const product = validProduct();
  product.priceHistory.push({
    price: 80,
    currency: "NGN",
    verified: false,
    observedAt: "2026-12-10T11:30:00.000Z",
    verifiedAt: null,
    evidenceUrl: "",
  });
  expectFailure(product, "genuine_price");
});

test("holds when current price differs from the newest verified observation", () => {
  const product = validProduct();
  product.currentPrice = 79;
  expectFailure(product, "genuine_price");
});

test("holds unsupported advertised discounts", () => {
  const product = validProduct();
  product.claimedDiscountPercent = 40;
  expectFailure(product, "genuine_price");
});

test("holds country offers without verified delivery, tax and import status", () => {
  const product = validProduct();
  product.countryOffers[0].taxImportVerified = false;
  expectFailure(product, "stock_and_delivery");
});

test("holds a country offer that is not deliverable", () => {
  const product = validProduct();
  product.countryOffers[0].deliverable = false;
  expectFailure(product, "stock_and_delivery");
});

test("holds images without attribution", () => {
  const product = validProduct();
  product.images[0].attributionText = "";
  expectFailure(product, "product_images");
});

test("holds products without a current relevant and authorised image", () => {
  const product = validProduct();
  product.images[0].authorized = false;
  expectFailure(product, "product_images");
});

test("holds unverified product descriptions", () => {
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

test("holds a product when advertiser terms are missing", () => {
  const product = validProduct();
  product.affiliateProgramTerms = null;
  expectFailure(product, "affiliate_program_terms");
});

test("holds a product when advertiser terms exclude the destination country", () => {
  const product = validProduct();
  product.affiliateProgramTerms.serviceableCountryCodes = ["US"];
  expectFailure(product, "affiliate_program_terms");
});

test("holds a product without verified advertiser service-area approval", () => {
  const product = validProduct();
  product.advertiserCountryApproved = false;
  expectFailure(product, "advertiser_country_approval");
});

test("holds a product whose source is not active", () => {
  const product = validProduct();
  product.sourceActive = false;
  expectFailure(product, "source_active");
});

test("holds Jumia products without a verified identity match", () => {
  const product = validProduct();
  product.productMatchStatus = "unverified";
  expectFailure(product, "product_identity_match");
});
