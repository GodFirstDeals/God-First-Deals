import { evaluateAdvertiserCountryAvailability } from "../advertiser-country-coverage.js";

const COUNTRY_CODE = /^[A-Z]{2}$/;
const MAX_TERMS_AGE_MS = 90 * 24 * 60 * 60 * 1000;

function validSource(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Normalize an advertiser's complete allowlist without silently dropping
 * malformed entries. A partial/uncertain list is not safe to use.
 */
export function resolveVerifiedAdvertiserAllowlist({ terms, activeCountryCodes, now = Date.now() }) {
  if (!terms || terms.verification_status !== "verified" || !validSource(terms.source_url)) {
    return { allowed: false, reason: "advertiser_terms_missing_unverified_or_invalid_source" };
  }
  const reviewedAt = Date.parse(terms.reviewed_at || "");
  const expiresAt = terms.expires_at ? Date.parse(terms.expires_at) : null;
  if (!Number.isFinite(reviewedAt) || reviewedAt > now || now - reviewedAt > MAX_TERMS_AGE_MS ||
      (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= now))) {
    return { allowed: false, reason: "advertiser_terms_stale_future_or_expired" };
  }

  const raw = terms.terms_data?.serviceable_country_codes;
  const explicitWorldwide = terms.terms_data?.worldwide_coverage === true &&
    terms.terms_data?.worldwide_coverage_explicit === true;
  if (!Array.isArray(raw) || (!raw.length && !explicitWorldwide)) {
    return { allowed: false, reason: "explicit_advertiser_country_allowlist_required" };
  }
  const normalized = raw.map((value) => typeof value === "string" ? value.trim().toUpperCase() : "");
  if (normalized.some((code) => !COUNTRY_CODE.test(code))) {
    return { allowed: false, reason: "advertiser_allowlist_contains_invalid_country_code" };
  }
  const countryCodes = [...new Set(normalized)].sort();
  const active = new Set((activeCountryCodes || []).map((code) => String(code).toUpperCase()));
  const missing = countryCodes.filter((code) => !active.has(code));
  if (missing.length) {
    return { allowed: false, reason: "advertiser_allowlist_country_missing_from_directory", missingCountryCodes: missing };
  }
  return { allowed: true, countryCodes, worldwide: explicitWorldwide, sourceUrl: terms.source_url };
}

/** Apply the shared two-gate resolver to one product and one shopper country. */
export function evaluateNetworkProductCountry({ terms, productEvidence, countryCode, now = Date.now() }) {
  const evidenceCountry = productEvidence?.country_code ?? productEvidence?.countryCode;
  if (typeof countryCode !== "string" || evidenceCountry !== countryCode.toUpperCase()) {
    return { allowed: false, reason: "product_service_area_country_mismatch_or_missing" };
  }
  return evaluateAdvertiserCountryAvailability({
    terms,
    serviceArea: productEvidence,
    countryCode,
    now,
  });
}

/** Stable country-isolated identity for provider staging and deduplication. */
export function networkCountryIdempotencyKey({ network, advertiserId, productId, countryCode }) {
  const parts = [network, advertiserId, productId, countryCode].map((part) => String(part || "").trim());
  if (parts.some((part) => !part) || !COUNTRY_CODE.test(parts[3])) {
    throw new Error("Network, advertiser, product and ISO country code are required.");
  }
  return parts.join(":").toLowerCase();
}
