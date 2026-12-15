import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateDraftProductsForCountry } from "../src/lib/autobot/supabase-service.js";

function minutesAgo(minutes) {
  return new Date(Date.now() - minutes * 60 * 1000).toISOString();
}

function mockClient(tables, isAdmin = true) {
  return {
    rpc: async () => ({ data: isAdmin, error: null }),
    from(table) {
      const filters = [];
      const orders = [];
      const query = {
        select() { return this; },
        eq(column, value) {
          filters.push((row) => row[column] === value);
          return this;
        },
        in(column, values) {
          filters.push((row) => values.includes(row[column]));
          return this;
        },
        order(column, options = {}) {
          orders.push({ column, ascending: options.ascending !== false });
          return this;
        },
        then(resolve, reject) {
          let rows = [...(tables[table] ?? [])].filter((row) => filters.every((fn) => fn(row)));
          for (const order of orders) {
            rows.sort((a, b) => {
              const left = a[order.column];
              const right = b[order.column];
              const comparison = left < right ? -1 : left > right ? 1 : 0;
              return order.ascending ? comparison : -comparison;
            });
          }
          return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
}

function evidenceTables(accountStatus = "active") {
  const description = "A verified description for the product.";
  const verifiedAt = minutesAgo(1);
  const common = {
    verification_status: "verified",
    observed_at: verifiedAt,
    verified_at: verifiedAt,
    expires_at: null,
  };
  return {
    countries: [{ id: "country-1", code: "NG", default_locale: "en", is_active: true }],
    products: [{ id: "product-1", slug: "sample-product", status: "draft", source_active: true }],
    product_offers: [{
      id: "offer-1", product_id: "product-1", country_id: "country-1",
      affiliate_program_id: "program-1", affiliate_account_id: "account-1",
      affiliate_url: "https://affiliate.example/track", link_validation_status: "valid",
      link_validated_at: verifiedAt, price: 80, list_price: 90,
      currency_code: "NGN", availability: "in_stock", is_active: true,
      product_match_status: "matched", product_match_verified_at: verifiedAt,
    }],
    product_images: [{
      id: "image-1", product_id: "product-1",
      image_url: "https://cdn.example/product.jpg", alt_text: "Product image",
      is_active: true, position: 0,
    }],
    product_translations: [{
      product_id: "product-1", locale: "en", name: "Sample product",
      description,
    }],
    affiliate_programs: [{ id: "program-1", network: "jumia", is_active: true }],
    affiliate_accounts: [{ id: "account-1", status: accountStatus }],
    affiliate_program_terms: [{
      affiliate_program_id: "program-1",
      verification_status: "verified",
      source_url: "https://market.example/affiliate-terms",
      reviewed_at: verifiedAt,
      expires_at: null,
      terms_data: { serviceable_country_codes: ["NG"] },
    }],
    affiliate_program_service_areas: [{
      affiliate_program_id: "program-1",
      country_id: "country-1",
      verification_status: "verified",
      source_url: "https://market.example/service-area",
      verified_at: verifiedAt,
      expires_at: null,
    }],
    product_source_evidence: [{
      ...common, product_id: "product-1", affiliate_program_id: "program-1",
      rating: 4.6, review_count: 120, seller_positive_rating: 95,
      seller_months_selling: 18, badge_check_available: true, seller_badges: ["Official Store"],
      source_name: "Marketplace product page",
      source_url: "https://market.example/product",
    }],
    offer_country_evidence: [{
      ...common, product_offer_id: "offer-1", country_id: "country-1",
      in_stock: true, delivery_available: true, tax_status: "confirmed",
      import_status: "confirmed", source_name: "Marketplace delivery page",
      source_url: "https://market.example/delivery",
    }],
    product_image_evidence: [{
      ...common, product_image_id: "image-1",
      source_name: "Marketplace image feed", source_url: "https://market.example/image",
      authorization_status: "authorized", relevance_status: "relevant",
      image_valid: true, attribution_text: "Marketplace product image",
    }],
    product_description_evidence: [{
      ...common, product_id: "product-1", locale: "en",
      source_name: "Marketplace product page", source_url: "https://market.example/product",
      description_hash: createHash("md5").update(description, "utf8").digest("hex"),
    }],
    price_history: [
      {
        product_offer_id: "offer-1", price: 100, currency_code: "NGN",
        observed_at: new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(),
        verification_status: "verified", verified_at: verifiedAt,
        evidence_url: "https://market.example/price-old",
        expires_at: new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString(),
      },
      {
        product_offer_id: "offer-1", price: 90, currency_code: "NGN",
        observed_at: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
        verification_status: "verified", verified_at: verifiedAt,
        evidence_url: "https://market.example/price-mid", expires_at: null,
      },
      {
        product_offer_id: "offer-1", price: 80, currency_code: "NGN",
        observed_at: verifiedAt, verification_status: "verified",
        verified_at: verifiedAt, evidence_url: "https://market.example/price-current",
        expires_at: null,
      },
    ],
  };
}

test("Supabase service approves a fully evidenced draft for its selected country", async () => {
  const result = await validateDraftProductsForCountry("NG", mockClient(evidenceTables()));
  assert.equal(result.total, 1);
  assert.equal(result.approvedForReview, 1);
  assert.equal(result.heldOrRejected, 0);
  assert.equal(result.results[0].status, "approved_for_publication_review");
  assert.equal(result.results[0].validation.failures.length, 0);
});

test("Supabase service holds an offer linked to a paused affiliate account", async () => {
  const result = await validateDraftProductsForCountry(
    "NG",
    mockClient(evidenceTables("paused"))
  );
  assert.equal(result.approvedForReview, 0);
  assert.equal(result.heldOrRejected, 1);
  assert.ok(result.results[0].validation.failures.some((item) => item.gate === "affiliate_link"));
});


test("Supabase service preserves expired historical observations for discount baselines", async () => {
  const result = await validateDraftProductsForCountry("NG", mockClient(evidenceTables()));
  assert.equal(result.results[0].validation.checks.find((item) => item.gate === "genuine_price")?.passed, true);
});

test("Supabase service fails closed when badge capability is unknown on a badge-enabled marketplace", async () => {
  const tables = evidenceTables();
  Reflect.deleteProperty(tables.product_source_evidence[0], "badge_check_available");
  const result = await validateDraftProductsForCountry("NG", mockClient(tables));
  assert.equal(result.approvedForReview, 0);
  assert.ok(result.results[0].validation.failures.some((item) => item.gate === "trust_badge"));
});

test("Supabase service fails closed when advertiser terms are missing", async () => {
  const tables = evidenceTables();
  tables.affiliate_program_terms = [];
  const result = await validateDraftProductsForCountry("NG", mockClient(tables));
  assert.equal(result.approvedForReview, 0);
  assert.equal(result.heldOrRejected, 1);
  assert.ok(result.results[0].validation.failures.some((item) => item.gate === "affiliate_program_terms"));
});

test("Supabase service fails closed when advertiser service-area approval is missing", async () => {
  const tables = evidenceTables();
  tables.affiliate_program_service_areas = [];
  const result = await validateDraftProductsForCountry("NG", mockClient(tables));
  assert.equal(result.approvedForReview, 0);
  assert.equal(result.heldOrRejected, 1);
  assert.ok(result.results[0].validation.failures.some((item) => item.gate === "advertiser_country_approval"));
});
