import { createHash } from "node:crypto";

const MAX_AGE = Object.freeze({
  affiliateLink: 24 * 60 * 60 * 1000,
  productSource: 30 * 24 * 60 * 60 * 1000,
  country: 24 * 60 * 60 * 1000,
  image: 90 * 24 * 60 * 60 * 1000,
  description: 90 * 24 * 60 * 60 * 1000,
  currentPrice: 6 * 60 * 60 * 1000,
});

const REQUIRED_BADGES = Object.freeze({
  jumia: ["official store", "verified seller"],
  aliexpress: ["top brand", "choice"],
});

function text(value, label) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(label + " is required.");
  }
  return value.trim();
}

function https(value, label) {
  const url = text(value, label);
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error(label + " must be a valid HTTPS URL."); }
  if (parsed.protocol !== "https:") throw new Error(label + " must use HTTPS.");
  return parsed.toString();
}

function timestamp(value, label, now, maxAge) {
  const parsed = Date.parse(value ?? "");
  if (!Number.isFinite(parsed) || parsed > now || now - parsed > maxAge) {
    throw new Error(label + " is missing, future-dated, or stale.");
  }
  return new Date(parsed).toISOString();
}

function verifiedAt(observedAt, value, label, now) {
  const parsed = Date.parse(value ?? "");
  const observed = Date.parse(observedAt);
  if (!Number.isFinite(parsed) || parsed < observed || parsed > now) {
    throw new Error(label + " must be at or after observation and not in the future.");
  }
  return new Date(parsed).toISOString();
}

function expiry(value, label, now) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed <= now) throw new Error(label + " has expired.");
  return new Date(parsed).toISOString();
}

function historicalExpiry(value, observedAt, label) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Date.parse(value);
  const observed = Date.parse(observedAt);
  if (!Number.isFinite(parsed) || parsed <= observed) {
    throw new Error(label + " must expire after its observation time.");
  }
  return new Date(parsed).toISOString();
}

function slugify(value) {
  return String(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90);
}

function sameNumber(a, b) {
  return Number.isFinite(Number(a)) && Number.isFinite(Number(b)) && Number(a) === Number(b);
}

export function buildAutobotCataloguePayload({
  candidate,
  affiliate,
  evidence,
  destinationCountry,
  slug = undefined,
  now = Date.now(),
}) {
  if (!candidate || typeof candidate !== "object") throw new Error("Marketplace candidate is required.");
  if (!evidence || typeof evidence !== "object") throw new Error("Independent evidence pack is required.");
  if (!destinationCountry || typeof destinationCountry !== "object") throw new Error("Destination country is required.");

  const countryCode = text(destinationCountry.code, "Destination country code").toUpperCase();
  const currency = text(destinationCountry.currency, "Destination currency").toUpperCase();
  const locale = text(destinationCountry.locale, "Destination locale");
  if (!/^[A-Z]{2}$/.test(countryCode) || !/^[A-Z]{3}$/.test(currency)) {
    throw new Error("Destination country or currency code is invalid.");
  }
  if (String(candidate.countryCode || "").toUpperCase() !== countryCode) {
    throw new Error("Candidate country does not match the selected destination.");
  }

  const title = text(candidate.title, "Product title");
  const productUrl = https(candidate.productUrl, "Marketplace product URL");
  const externalProductId = text(candidate.externalProductId, "Marketplace product ID");
  const sourceUrl = https(candidate.sourceEvidence?.sourceUrl, "Marketplace source evidence URL");
  const candidatePrice = candidate.price;
  const price = Number(candidatePrice?.amount);
  const candidateCurrency = String(candidatePrice?.currency || "").toUpperCase();
  if (!Number.isFinite(price) || price <= 0 || candidateCurrency !== currency) {
    throw new Error("Candidate price and currency must match the selected country.");
  }

  const affiliateUrl = https(affiliate?.url, "Validated affiliate URL");
  if (affiliate?.valid !== true) throw new Error("Affiliate tracking link has not been independently validated.");
  const linkObserved = timestamp(affiliate.validatedAt, "Affiliate link validation time", now, MAX_AGE.affiliateLink);
  const httpStatus = Number(affiliate.httpStatus);
  if (!Number.isInteger(httpStatus) || httpStatus < 200 || httpStatus > 399) {
    throw new Error("Affiliate link did not return a successful HTTP status.");
  }
  const finalUrl = affiliate.finalUrl ? https(affiliate.finalUrl, "Affiliate final URL") : null;

  const productEvidence = evidence.product;
  if (!productEvidence || productEvidence.verified !== true) throw new Error("Verified product and seller evidence is required.");
  const productObserved = timestamp(productEvidence.observedAt, "Product evidence observation", now, MAX_AGE.productSource);
  const productVerified = verifiedAt(productObserved, productEvidence.verifiedAt, "Product evidence verification time", now);
  const productExpiry = expiry(productEvidence.expiresAt, "Product evidence", now);
  if (Date.parse(productObserved) !== Date.parse(candidate.sourceEvidence?.observedAt ?? "")) {
    throw new Error("Product evidence observation does not match the staged source observation.");
  }
  if (https(productEvidence.sourceUrl, "Product evidence source URL") !== sourceUrl) {
    throw new Error("Verified product evidence source does not match the staged marketplace feed.");
  }
  const seller = candidate.seller ?? {};
  if (!sameNumber(productEvidence.rating, seller.rating) ||
      !sameNumber(productEvidence.reviewCount, seller.reviewCount) ||
      !sameNumber(productEvidence.sellerPositiveRating, seller.positiveRating) ||
      !sameNumber(productEvidence.sellerMonthsSelling, seller.monthsSelling)) {
    throw new Error("Verified seller metrics do not match the original marketplace candidate.");
  }
  if (Number(productEvidence.rating) < 4 || Number(productEvidence.reviewCount) < 50 ||
      Number(productEvidence.sellerPositiveRating) < 85 || Number(productEvidence.sellerMonthsSelling) < 6) {
    throw new Error("Product or seller does not meet the minimum quality thresholds.");
  }
  if (productEvidence.badgeCapabilityVerified !== true || typeof productEvidence.badgeCheckAvailable !== "boolean") {
    throw new Error("Seller badge availability must be explicitly verified.");
  }
  const badges = Array.isArray(productEvidence.sellerBadges) ? productEvidence.sellerBadges.map(String) : [];
  const candidateBadges = Array.isArray(seller.badges) ? seller.badges.map(String) : [];
  if (badges.join("|") !== candidateBadges.join("|") ||
      productEvidence.badgeCheckAvailable !== seller.badgeCheckAvailable) {
    throw new Error("Verified seller badges or badge-check availability do not match the marketplace candidate.");
  }
  const network = String(candidate.network || candidate.source || "").toLowerCase();
  const acceptedBadges = REQUIRED_BADGES[network] ?? [];
  if (acceptedBadges.length && (!productEvidence.badgeCheckAvailable ||
      !badges.some((badge) => acceptedBadges.includes(badge.trim().toLowerCase())))) {
    throw new Error("A recognised seller badge is required for this marketplace.");
  }
  if (!acceptedBadges.length && productEvidence.badgeCheckAvailable && badges.length === 0) {
    throw new Error("The marketplace exposes badge checks but no seller badge was verified.");
  }

  const countryEvidence = evidence.country;
  if (!countryEvidence || countryEvidence.verified !== true ||
      countryEvidence.inStock !== true || countryEvidence.deliverable !== true ||
      countryEvidence.taxStatus !== "confirmed" && countryEvidence.taxStatus !== "not_applicable" ||
      countryEvidence.importStatus !== "confirmed" && countryEvidence.importStatus !== "not_applicable") {
    throw new Error("Current destination-country stock, delivery, tax and import evidence is required.");
  }
  const countryObserved = timestamp(countryEvidence.observedAt, "Country evidence observation", now, MAX_AGE.country);
  const countryVerified = verifiedAt(countryObserved, countryEvidence.verifiedAt, "Country evidence verification time", now);
  const countryExpiry = expiry(countryEvidence.expiresAt, "Country evidence", now);

  const description = evidence.description;
  if (!description || description.verified !== true) throw new Error("Verified product description evidence is required.");
  if (description.locale !== locale) throw new Error("Description locale must match the destination country.");
  const descriptionText = text(description.text, "Verified product description");
  const descriptionUrl = https(description.sourceUrl, "Description evidence URL");
  const descriptionObserved = timestamp(description.observedAt, "Description evidence observation", now, MAX_AGE.description);
  const descriptionVerified = verifiedAt(descriptionObserved, description.verifiedAt, "Description evidence verification time", now);
  const descriptionExpiry = expiry(description.expiresAt, "Description evidence", now);

  const imageEvidence = Array.isArray(evidence.images) ? evidence.images : [];
  const candidateImageUrls = new Set((candidate.images ?? []).map((image) => image?.url).filter(Boolean));
  const images = imageEvidence.map((item, index) => {
    if (item?.verified !== true || item.authorized !== true || item.relevant !== true || item.valid !== true) {
      throw new Error("Every imported image must have verified validity, relevance and usage authorisation.");
    }
    const imageUrl = https(item.url, "Product image URL");
    if (!candidateImageUrls.has(imageUrl)) throw new Error("Image URL does not match the original marketplace candidate.");
    const observedAt = timestamp(item.observedAt, "Image evidence observation", now, MAX_AGE.image);
    const verified = verifiedAt(observedAt, item.verifiedAt, "Image evidence verification time", now);
    return {
      image_url: imageUrl,
      alt_text: text(item.altText, "Image alt text"),
      position: Number.isInteger(item.position) && item.position >= 0 ? item.position : index,
      source_name: text(item.sourceName, "Image source name"),
      source_url: https(item.sourceUrl, "Image evidence URL"),
      attribution_text: text(item.attributionText, "Image attribution"),
      observed_at: observedAt,
      verified_at: verified,
      expires_at: expiry(item.expiresAt, "Image evidence", now),
      verification_status: "verified",
      authorization_status: "authorized",
      relevance_status: "relevant",
      image_valid: true,
    };
  });
  if (images.length === 0) throw new Error("At least one verified authorised product image is required.");

  const priceHistory = Array.isArray(evidence.priceHistory) ? evidence.priceHistory : [];
  if (priceHistory.length < 3) throw new Error("At least three verified comparable price observations are required.");
  const normalisedHistory = priceHistory.map((item) => {
    if (item?.verified !== true || Number(item.price) <= 0 || String(item.currency).toUpperCase() !== currency) {
      throw new Error("Price history contains unverified, invalid or mismatched observations.");
    }
    const observedAt = Date.parse(item.observedAt ?? "");
    if (!Number.isFinite(observedAt) || observedAt > now) throw new Error("Price observation time is invalid.");
    const verified = verifiedAt(new Date(observedAt).toISOString(), item.verifiedAt, "Price evidence verification time", now);
    return {
      price: Number(item.price),
      currency_code: currency,
      observed_at: new Date(observedAt).toISOString(),
      verification_status: "verified",
      evidence_url: https(item.evidenceUrl, "Price evidence URL"),
      verified_at: verified,
      expires_at: historicalExpiry(item.expiresAt, new Date(observedAt).toISOString(), "Price evidence"),
    };
  }).sort((a, b) => Date.parse(a.observed_at) - Date.parse(b.observed_at));
  const latestPrice = normalisedHistory.at(-1);
  if (latestPrice.price !== price || latestPrice.currency_code !== currency ||
      Date.parse(latestPrice.observed_at) !== Date.parse(candidatePrice.observedAt) ||
      now - Date.parse(latestPrice.observed_at) > MAX_AGE.currentPrice ||
      (latestPrice.expires_at && Date.parse(latestPrice.expires_at) <= now)) {
    throw new Error("Newest verified price history must match the current candidate price and be less than six hours old.");
  }

  const productMatch = evidence.productMatch ?? {};
  if (network === "jumia" && (
    productMatch.status !== "matched" ||
    !productMatch.verifiedAt ||
    !productMatch.productId
  )) {
    throw new Error("Jumia product identity match evidence is required.");
  }

  return {
    product: {
      slug: slug ? text(slug, "Product slug") : slugify(title) + "-" + slugify(externalProductId).slice(0, 24),
      sku: candidate.sku ?? null,
      brand: candidate.brand ?? null,
      reference_url: productUrl,
    },
    translation: {
      locale,
      name: title,
      short_description: candidate.shortDescription ?? null,
      description: descriptionText,
      features: Array.isArray(candidate.features) ? candidate.features : [],
    },
    offer: {
      country_code: countryCode,
      external_offer_id: candidate.externalOfferId ?? null,
      affiliate_url: affiliateUrl,
      link_validation_status: "valid",
      link_validated_at: linkObserved,
      link_validation_http_status: httpStatus,
      link_validation_final_url: finalUrl,
      price,
      list_price: Number.isFinite(Number(candidate.listPrice)) && Number(candidate.listPrice) > price
        ? Number(candidate.listPrice) : null,
      currency_code: currency,
      availability: "in_stock",
      product_match_status: network === "jumia" ? "matched" : "unverified",
      product_match_verified_at: network === "jumia" ? new Date(Date.parse(productMatch.verifiedAt)).toISOString() : null,
      product_match_product_id: network === "jumia" ? String(productMatch.productId) : null,
    },
    source_evidence: {
      external_product_id: externalProductId,
      rating: Number(productEvidence.rating),
      review_count: Number(productEvidence.reviewCount),
      seller_positive_rating: Number(productEvidence.sellerPositiveRating),
      seller_months_selling: Number(productEvidence.sellerMonthsSelling),
      seller_badges: badges,
      badge_check_available: productEvidence.badgeCheckAvailable,
      source_name: text(productEvidence.sourceName, "Product evidence source name"),
      source_url: https(productEvidence.sourceUrl, "Product evidence source URL"),
      source_record_id: externalProductId,
      verification_status: "verified",
      observed_at: productObserved,
      verified_at: productVerified,
      expires_at: productExpiry,
    },
    country_evidence: {
      in_stock: true,
      delivery_available: true,
      delivery_information: countryEvidence.deliveryInformation ?? {},
      tax_status: countryEvidence.taxStatus,
      tax_information: countryEvidence.taxInformation ?? {},
      import_status: countryEvidence.importStatus,
      import_information: countryEvidence.importInformation ?? {},
      restrictions: Array.isArray(countryEvidence.restrictions) ? countryEvidence.restrictions : [],
      source_name: text(countryEvidence.sourceName, "Country evidence source name"),
      source_url: https(countryEvidence.sourceUrl, "Country evidence URL"),
      source_record_id: countryEvidence.sourceRecordId ?? null,
      verification_status: "verified",
      observed_at: countryObserved,
      verified_at: countryVerified,
      expires_at: countryExpiry,
    },
    description_evidence: {
      source_name: text(description.sourceName, "Description evidence source name"),
      source_url: descriptionUrl,
      source_record_id: description.sourceRecordId ?? externalProductId,
      verified_claims: Array.isArray(description.verifiedClaims) ? description.verifiedClaims : [],
      description_hash: createHash("md5").update(descriptionText, "utf8").digest("hex"),
      verification_status: "verified",
      observed_at: descriptionObserved,
      verified_at: descriptionVerified,
      expires_at: descriptionExpiry,
    },
    images,
    price_history: normalisedHistory,
  };
}
