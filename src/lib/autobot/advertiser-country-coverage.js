/**
 * Fail-closed country permission resolver shared by every affiliate-network adapter.
 * Provider adapters must pass the advertiser's own documented market list; never infer
 * coverage from the network's home country, currency, shipping anecdotes or missing data.
 */
export function normalizeAdvertiserCountryCoverage(input = {}) {
  const sourceUrl = typeof input.sourceUrl === "string" ? input.sourceUrl.trim() : "";
  const sourceValid = (() => { try { const url = new URL(sourceUrl); return url.protocol === "https:" || url.protocol === "http:"; } catch { return false; } })();
  const raw = Array.isArray(input.countryCodes) ? input.countryCodes : [];
  const countryCodes = [...new Set(raw.filter((code) => typeof code === "string" && /^[A-Za-z]{2}$/.test(code.trim())).map((code) => code.trim().toUpperCase()))].sort();
  const worldwide = input.worldwideCoverage === true && input.worldwideExplicit === true;
  return { countryCodes, worldwide, sourceUrl: sourceValid ? sourceUrl : null,
    verificationStatus: input.verificationStatus === "verified" && sourceValid && (countryCodes.length > 0 || worldwide) ? "verified" : "needs_review",
    reviewedAt: input.reviewedAt ?? null, expiresAt: input.expiresAt ?? null };
}
function currentEvidence(row, now) {
  if (!row || row.verification_status !== "verified") return false;
  const verifiedAt = Date.parse(row.verified_at || row.reviewed_at || "");
  const expiresAt = row.expires_at ? Date.parse(row.expires_at) : null;
  if (!Number.isFinite(verifiedAt) || verifiedAt > now || (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= now))) return false;
  try { const url = new URL(row.source_url || ""); return url.protocol === "https:" || url.protocol === "http:"; } catch { return false; }
}
/** Requires current advertiser terms and a current country-specific service-area record. */
export function evaluateAdvertiserCountryAvailability({ terms, serviceArea, countryCode, now = Date.now() }) {
  const code = typeof countryCode === "string" ? countryCode.toUpperCase() : "";
  if (!/^[A-Z]{2}$/.test(code)) return { allowed: false, reason: "invalid_country_code" };
  if (!currentEvidence(terms, now)) return { allowed: false, reason: "advertiser_terms_missing_stale_or_unverified" };
  const countries = terms.terms_data?.serviceable_country_codes;
  const explicitWorldwide = terms.terms_data?.worldwide_coverage === true && terms.terms_data?.worldwide_coverage_explicit === true;
  if (!(Array.isArray(countries) && countries.includes(code)) && !explicitWorldwide) return { allowed: false, reason: "country_not_listed_by_advertiser" };
  if (!currentEvidence(serviceArea, now)) return { allowed: false, reason: "service_area_evidence_missing_stale_or_unverified" };
  return { allowed: true, reason: explicitWorldwide && !(countries ?? []).includes(code) ? "explicit_worldwide_plus_country_verification" : "advertiser_country_verified" };
}
