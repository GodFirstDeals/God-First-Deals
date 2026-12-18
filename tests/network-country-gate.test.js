import test from "node:test";
import assert from "node:assert/strict";
import { resolveVerifiedAdvertiserAllowlist, evaluateNetworkProductCountry, networkCountryIdempotencyKey } from "../src/lib/autobot/connectors/network-country-gate.js";

const now = Date.parse("2026-12-18T12:00:00.000Z");
const terms = {
  verification_status: "verified",
  source_url: "https://advertiser.example/terms",
  reviewed_at: "2026-12-01T00:00:00.000Z",
  expires_at: "2027-01-01T00:00:00.000Z",
  terms_data: { serviceable_country_codes: ["DE", "FR", "GB"] },
};
const evidence = {
  verification_status: "verified",
  country_code: "DE",
  source_url: "https://advertiser.example/product-delivery",
  verified_at: "2026-12-17T00:00:00.000Z",
  expires_at: "2026-12-19T00:00:00.000Z",
};

test("preserves the complete advertiser allowlist, not a shopper-country subset", () => {
  const result = resolveVerifiedAdvertiserAllowlist({ terms, activeCountryCodes: ["DE", "FR", "GB", "NG"], now });
  assert.deepEqual(result.countryCodes, ["DE", "FR", "GB"]);
  assert.equal(result.allowed, true);
});

test("blocks any advertiser country missing from the active directory instead of dropping it", () => {
  const result = resolveVerifiedAdvertiserAllowlist({ terms, activeCountryCodes: ["DE", "FR"], now });
  assert.equal(result.allowed, false);
  assert.deepEqual(result.missingCountryCodes, ["GB"]);
});

test("blocks malformed entries rather than silently filtering the allowlist", () => {
  const result = resolveVerifiedAdvertiserAllowlist({
    terms: { ...terms, terms_data: { serviceable_country_codes: ["DE", "NIG"] } },
    activeCountryCodes: ["DE"],
    now,
  });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, "advertiser_allowlist_contains_invalid_country_code");
});

test("requires explicit worldwide terms and still requires product-country evidence", () => {
  const worldwideTerms = { ...terms, terms_data: { worldwide_coverage: true, worldwide_coverage_explicit: true, serviceable_country_codes: [] } };
  const result = resolveVerifiedAdvertiserAllowlist({ terms: worldwideTerms, activeCountryCodes: [], now });
  assert.equal(result.allowed, true);
  assert.equal(result.worldwide, true);
  assert.equal(evaluateNetworkProductCountry({ terms: worldwideTerms, productEvidence: evidence, countryCode: "NG", now }).allowed, false);
});

test("requires product-specific evidence even when the advertiser permits the country", () => {
  const permittedTerms = { ...terms, terms_data: { serviceable_country_codes: ["DE", "FR", "GB"] } };
  assert.equal(evaluateNetworkProductCountry({ terms: permittedTerms, productEvidence: null, countryCode: "DE", now }).allowed, false);
  assert.equal(evaluateNetworkProductCountry({ terms: permittedTerms, productEvidence: evidence, countryCode: "DE", now }).allowed, true);
});

test("blocks stale, future-dated, expired, unverified and source-less advertiser terms", () => {
  const variants = [
    { ...terms, reviewed_at: "2026-01-01T00:00:00.000Z" },
    { ...terms, reviewed_at: "2027-01-01T00:00:00.000Z" },
    { ...terms, expires_at: "2026-12-17T00:00:00.000Z" },
    { ...terms, verification_status: "pending" },
    { ...terms, source_url: "javascript:alert(1)" },
  ];
  for (const item of variants) {
    assert.equal(resolveVerifiedAdvertiserAllowlist({ terms: item, activeCountryCodes: ["DE", "FR", "GB"], now }).allowed, false);
  }
});

test("isolates identical products by country in staging keys", () => {
  const de = networkCountryIdempotencyKey({ network: "cj", advertiserId: "123", productId: "sku-1", countryCode: "DE" });
  const fr = networkCountryIdempotencyKey({ network: "cj", advertiserId: "123", productId: "sku-1", countryCode: "FR" });
  assert.notEqual(de, fr);
  assert.equal(de, "cj:123:sku-1:de");
  assert.throws(() => networkCountryIdempotencyKey({ network: "cj", advertiserId: "123", productId: "sku-1", countryCode: "NIG" }), /ISO country/);
});
