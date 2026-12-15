import {
  validateDraftProductsForCountry,
} from "../src/lib/autobot/supabase-service.js";
import { test } from "node:test";
import assert from "node:assert/strict";

const recentEvidence = new Date(Date.now() - 60 * 60 * 1000).toISOString();
const verifiedEvidenceAt = new Date(Date.now() - 59 * 60 * 1000).toISOString();

import {
  validateProduct,
} from "../src/lib/autobot/validation.js";

// A sample product that passes every validation requirement.
/** @returns {any} */
function validProduct() {
  return {
    sourceActive: true,
    advertiserCountryApproved: true,
    affiliateProgramTerms: {
      verified: true,
      sourceUrl: "https://shop.example/affiliate-terms",
      reviewedAt: verifiedEvidenceAt,
      expiresAt: null,
      serviceableCountryCodes: ["NG"],
    },
    productMatchStatus: "matched",
    productMatchVerifiedAt: verifiedEvidenceAt,
    network: "jumia",

    rating: 4.5,
    reviewCount: 120,

    sellerPositiveRating: 95,
    sellerMonthsSelling: 18,

    badgeCapabilityVerified: true,
    badgeCheckAvailable: true,
    trustBadges: ["Official Store"],

    currentPrice: 80,
    currency: "NGN",
    claimedDiscountPercent: 10,

    priceHistory: [
      { price: 100, currency: "NGN", verified: true, observedAt: "2026-12-08T08:00:00.000Z", verifiedAt: verifiedEvidenceAt, evidenceUrl: "https://example.com/price-1" },
      { price: 90, currency: "NGN", verified: true, observedAt: "2026-12-09T08:00:00.000Z", verifiedAt: verifiedEvidenceAt, evidenceUrl: "https://example.com/price-2" },
      { price: 80, currency: "NGN", verified: true, observedAt: recentEvidence, verifiedAt: verifiedEvidenceAt, evidenceUrl: "https://example.com/price-current" },
    ],

    countryOffers: [
      {
        countryCode: "NG",
        verified: true,
        verifiedAt: verifiedEvidenceAt,
        evidenceUrl: "https://example.com/delivery",
        inStock: true,
        deliverable: true,
        taxImportVerified: true,
        price: 80,
        currency: "NGN",
      },
    ],

    images: [
      {
        url: "https://example.com/product.jpg",
        verified: true,
        relevant: true,
        authorized: true,
        attributionText: "Marketplace product image",
        verifiedAt: verifiedEvidenceAt,
        evidenceUrl: "https://example.com/image-source",
      },
    ],

    description: "Product description based on verified facts.",
    descriptionVerified: true,
    descriptionEvidenceFresh: true,
    descriptionEvidenceUrl: "https://example.com/product",

    affiliateUrl: "https://example.com/affiliate-link",
    affiliateLinkVerified: true,
    affiliateAccountActive: true,
    affiliateProgramActive: true,
  };
}

// Helper to confirm that a particular requirement fails.
function failedGate(product, gate, country = "NG") {
  const report = validateProduct(product, country);

  assert.equal(
    report.checks.find((item) => item.gate === gate)?.passed,
    false,
    `Expected ${gate} to fail`
  );

  assert.equal(report.eligible, false);

  assert.ok(
    report.failures.some((item) => item.gate === gate)
  );
}

// TEST 1: Fully qualified product.
test("approves a product when every requirement passes", () => {
  const report = validateProduct(validProduct(), "NG");

  assert.equal(report.eligible, true);
  assert.equal(report.failures.length, 0);

  assert.equal(
    report.status,
    "approved_for_publication_review"
  );
});

// TEST 2: Product rating below 4.0.
test("rejects a product below 4.0 rating", () => {
  const product = validProduct();
  product.rating = 3.9;

  failedGate(product, "product_rating");
});

// TEST 3: Fewer than 50 reviews.
test("rejects a product with fewer than 50 reviews", () => {
  const product = validProduct();
  product.reviewCount = 49;

  failedGate(product, "review_count");
});

// TEST 4: Seller rating below 85%.
test("rejects a seller below 85% positive rating", () => {
  const product = validProduct();
  product.sellerPositiveRating = 84;

  failedGate(product, "seller_rating");
});

// TEST 5: Seller history below six months.
test("rejects a seller with less than six months history", () => {
  const product = validProduct();
  product.sellerMonthsSelling = 5;

  failedGate(product, "seller_history");
});

// TEST 6: Missing recognised trust badge.
test("rejects a product without a recognised trust badge", () => {
  const product = validProduct();
  product.trustBadges = [];

  failedGate(product, "trust_badge");
});

// TEST 7: Insufficient verified price history.
test("rejects a product without sufficient verified price history", () => {
  const product = validProduct();

  product.priceHistory = [
    { price: 90, currency: "NGN", verified: true },
  ];

  failedGate(product, "genuine_price");
});

// TEST 8: Fake or unsupported discount.
test("rejects an unsupported advertised discount", () => {
  const product = validProduct();
  product.claimedDiscountPercent = 30;

  failedGate(product, "genuine_price");
});

// TEST 9: Product unavailable in selected country.
test("rejects a product unavailable in the selected country", () => {
  const product = validProduct();

  failedGate(product, "stock_and_delivery", "GH");
});

// TEST 10: Missing product images.
test("rejects missing product images", () => {
  const product = validProduct();
  product.images = [];

  failedGate(product, "product_images");
});

// TEST 11: Unverified product description.
test("rejects an unverified product description", () => {
  const product = validProduct();
  product.descriptionVerified = false;

  failedGate(product, "product_description");
});

// TEST 12: Unverified affiliate link.
test("rejects an unverified affiliate link", () => {
  const product = validProduct();
  product.affiliateLinkVerified = false;

  failedGate(product, "affiliate_link");
});

// TEST 13: Missing country-specific price.
test("rejects a missing country-specific price", () => {
  const product = validProduct();
  Object.assign(product.countryOffers[0], { price: null });

  failedGate(product, "market_price");
});

// TEST 14: Missing product rating.
test("rejects missing product rating instead of assuming approval", () => {
  const product = validProduct();
  Reflect.deleteProperty(product, 'rating');

  failedGate(product, "product_rating");
});

// SECURITY TEST 15: Reject a missing Supabase client.
test("rejects validation when no Supabase client is provided", async () => {
  await assert.rejects(
    () => validateDraftProductsForCountry("NG"),
    /An authenticated Supabase client is required/
  );
});

// SECURITY TEST 16: Reject an invalid country code.
test("rejects an invalid country code", async () => {
  const client = {
    rpc: async () => ({ data: true, error: null }),
    from: () => {
      throw new Error("Database should not be queried");
    },
  };

  await assert.rejects(
    () => validateDraftProductsForCountry("Nigeria", client),
    /valid uppercase two-letter country code/
  );
});

// SECURITY TEST 17: Reject users who are not administrators.
test("rejects non-admin users before reading database records", async () => {
  let databaseQueries = 0;

  const client = {
    rpc: async (functionName) => {
      assert.equal(functionName, "is_admin");
      return { data: false, error: null };
    },
    from: () => {
      databaseQueries += 1;
      throw new Error("Database access must not happen");
    },
  };

  await assert.rejects(
    () => validateDraftProductsForCountry("NG", client),
    /Administrator access is required/
  );

  assert.equal(databaseQueries, 0);
});

// SECURITY TEST 18: Stop if administrator verification fails.
test("stops when administrator verification returns an error", async () => {
  let databaseQueries = 0;

  const client = {
    rpc: async () => ({
      data: null,
      error: { message: "Permission check failed" },
    }),
    from: () => {
      databaseQueries += 1;
      throw new Error("Database access must not happen");
    },
  };

  await assert.rejects(
    () => validateDraftProductsForCountry("NG", client),
    /Could not verify administrator access: Permission check failed/
  );

  assert.equal(databaseQueries, 0);
});
