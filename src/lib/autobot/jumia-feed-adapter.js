import { resolveAutobotCategory } from "./category-policy.js";

const COUNTRY_CURRENCIES = Object.freeze({
  NG: "NGN",
});

const MAX_FEED_AGE_MS = 6 * 60 * 60 * 1000;
const MAX_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function httpsUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function nonEmptyText(value, maxLength) {
  return typeof value === "string" &&
    value.trim().length > 0 &&
    value.trim().length <= maxLength;
}

function optionalNumber(value, min, max) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max ? number : null;
}

/**
 * Parse the God First Deals canonical Jumia partner-feed envelope.
 *
 * This module deliberately does not fetch marketplace pages, follow affiliate
 * redirects, verify image rights, or claim that feed data is independently
 * verified. It prepares records for a later evidence-review/staging step.
 */
export function prepareJumiaFeedBatch(feed, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const errors = [];

  if (!isObject(feed)) {
    return { accepted: false, errors: ["Feed must be a JSON object."], records: [], rejectedCount: 0 };
  }

  if (feed.schema_version !== 1) errors.push("schema_version must be 1.");
  if (String(feed.network || "").toLowerCase() !== "jumia") errors.push("network must be jumia.");
  const countryCode = String(feed.country_code || "").toUpperCase();
  const expectedCurrency = COUNTRY_CURRENCIES[countryCode];
  if (!expectedCurrency) errors.push("This adapter does not yet support the supplied country.");
  if (!Array.isArray(feed.records)) errors.push("records must be an array.");

  const generatedAt = Date.parse(feed.generated_at || "");
  if (!Number.isFinite(generatedAt)) {
    errors.push("generated_at must be a valid ISO date.");
  } else if (generatedAt > now + MAX_FUTURE_CLOCK_SKEW_MS) {
    errors.push("Feed timestamp is in the future.");
  } else if (now - generatedAt > MAX_FEED_AGE_MS) {
    errors.push("Feed is older than six hours; price data is too stale to import.");
  }

  if (!httpsUrl(feed.feed_url)) errors.push("feed_url must be an HTTPS source URL.");
  if (errors.length) {
    return { accepted: false, errors, records: [], rejectedCount: Array.isArray(feed.records) ? feed.records.length : 0 };
  }

  const seenIds = new Set();
  const records = [];
  const rejected = [];

  for (let index = 0; index < feed.records.length; index += 1) {
    const row = feed.records[index];
    const rowErrors = [];
    if (!isObject(row)) {
      rejected.push({ index, errors: ["Record must be a JSON object."] });
      continue;
    }

    const externalProductId = String(row.external_product_id || "").trim();
    if (!nonEmptyText(externalProductId, 160)) rowErrors.push("external_product_id is required (max 160 characters).");
    if (seenIds.has(externalProductId)) rowErrors.push("Duplicate external_product_id in this feed.");
    if (externalProductId) seenIds.add(externalProductId);

    if (!nonEmptyText(row.title, 180)) rowErrors.push("title is required (max 180 characters).");
    const canonicalCategory = resolveAutobotCategory(row.category);
    if (!canonicalCategory) rowErrors.push("category is missing or not in the approved category catalogue; candidate held.");
    if (!httpsUrl(row.product_url)) rowErrors.push("product_url must be HTTPS.");
    if (!httpsUrl(row.affiliate_url)) rowErrors.push("affiliate_url must be HTTPS.");
    if (!nonEmptyText(row.currency, 3) || row.currency.toUpperCase() !== expectedCurrency) {
      rowErrors.push("currency does not match the configured country currency.");
    }

    const price = optionalNumber(row.price, 0.01, 999999999);
    if (price === null) rowErrors.push("price must be a positive number.");
    const listPrice = row.list_price === null || row.list_price === undefined || row.list_price === ""
      ? null
      : optionalNumber(row.list_price, 0.01, 999999999);
    if (row.list_price !== null && row.list_price !== undefined && row.list_price !== "" && listPrice === null) {
      rowErrors.push("list_price must be a positive number when supplied.");
    }
    if (listPrice !== null && price !== null && listPrice < price) {
      rowErrors.push("list_price cannot be lower than price.");
    }

    const imageUrls = Array.isArray(row.image_urls) ? row.image_urls : [];
    if (imageUrls.some((url) => !httpsUrl(url))) {
      rowErrors.push("Every image_urls entry must be an HTTPS URL.");
    }
    if (rowErrors.length) {
      rejected.push({ index, externalProductId, errors: rowErrors });
      continue;
    }

    const observedAt = Date.parse(row.observed_at || feed.generated_at);
    if (!Number.isFinite(observedAt) || observedAt > now + MAX_FUTURE_CLOCK_SKEW_MS) {
      rejected.push({ index, externalProductId, errors: ["observed_at must be a valid non-future timestamp."] });
      continue;
    }
    if (now - observedAt > MAX_FEED_AGE_MS) {
      rejected.push({ index, externalProductId, errors: ["Price observation is older than six hours."] });
      continue;
    }

    const sellerRating = optionalNumber(row.seller_positive_rating, 0, 100);
    const rating = optionalNumber(row.rating, 0, 5);
    const reviewCount = Number.isInteger(Number(row.review_count)) && Number(row.review_count) >= 0
      ? Number(row.review_count)
      : null;
    const sellerMonthsSelling = Number.isInteger(Number(row.seller_months_selling)) && Number(row.seller_months_selling) >= 0
      ? Number(row.seller_months_selling)
      : null;

    records.push({
      source: "jumia",
      countryCode,
      externalProductId,
      title: row.title.trim(),
      description: nonEmptyText(row.description, 10000) ? row.description.trim() : null,
      category: canonicalCategory,
      productUrl: row.product_url,
      affiliateUrl: row.affiliate_url,
      affiliateLinkStatus: "unchecked",
      price: { amount: price, currency: expectedCurrency, observedAt: new Date(observedAt).toISOString(), verificationStatus: "unverified" },
      listPrice,
      availability: ["in_stock", "out_of_stock", "unknown"].includes(row.availability)
        ? row.availability
        : "unknown",
      seller: {
        rating,
        reviewCount,
        positiveRating: sellerRating,
        monthsSelling: sellerMonthsSelling,
        badges: Array.isArray(row.seller_badges)
          ? row.seller_badges.filter((badge) => nonEmptyText(badge, 80)).map((badge) => badge.trim())
          : [],
        badgeCheckAvailable: typeof row.badge_check_available === "boolean" ? row.badge_check_available : null,
        verificationStatus: "unverified",
      },
      images: imageUrls.map((url) => ({
        url,
        verificationStatus: "unverified",
        authorizationStatus: "unknown",
        relevanceStatus: "unverified",
      })),
      sourceEvidence: {
        sourceName: "Jumia partner feed (source not independently authenticated by this parser)",
        sourceUrl: feed.feed_url,
        observedAt: new Date(observedAt).toISOString(),
        verificationStatus: "unverified",
      },
      importState: "prepared_draft_only",
      warnings: [
        "Affiliate tracking URL has not been redirect-checked or approved.",
        "Price and seller metrics remain unverified until source evidence is reviewed.",
        "Stock, delivery, tax and import status must be verified separately for the destination country.",
        "Image usage authorization, relevance and attribution have not been established.",
      ],
    });
  }

  return {
    accepted: true,
    network: "jumia",
    countryCode,
    feedGeneratedAt: new Date(generatedAt).toISOString(),
    feedUrl: feed.feed_url,
    totalRecords: feed.records.length,
    preparedCount: records.length,
    rejectedCount: rejected.length,
    records,
    rejected,
    writesPerformed: false,
    publicationEnabled: false,
  };
}
