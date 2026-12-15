const ACCEPTED_BADGES = {
  jumia: ["official store", "verified seller"],
  aliexpress: ["top brand", "choice"],
};

function validUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function check(gate, passed, reason) {
  return { gate, passed, reason };
}

function isFreshEvidence(item, now) {
  if (!item || item.verified !== true) return false;
  const verifiedAt = Date.parse(item.verifiedAt || "");
  const expiresAt = item.expiresAt ? Date.parse(item.expiresAt) : null;
  return Number.isFinite(verifiedAt) &&
    verifiedAt <= now &&
    (expiresAt === null || (Number.isFinite(expiresAt) && expiresAt > now));
}

// Historical evidence remains useful after its observation window has passed.
// It must, however, have been verified by the time it was observed and have
// been valid at that observation time.
function isValidHistoricalPrice(item, now, currency) {
  if (
    !item ||
    item.verified !== true ||
    !Number.isFinite(item.price) ||
    item.price <= 0 ||
    item.currency !== currency ||
    !validUrl(item.evidenceUrl)
  ) return false;

  const observedAt = Date.parse(item.observedAt || "");
  const verifiedAt = Date.parse(item.verifiedAt || "");
  const expiresAt = item.expiresAt ? Date.parse(item.expiresAt) : null;

  return Number.isFinite(observedAt) &&
    observedAt <= now &&
    Number.isFinite(verifiedAt) &&
    verifiedAt <= now &&
    (expiresAt === null || (Number.isFinite(expiresAt) && expiresAt > observedAt));
}

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function validateProduct(product, targetCountry, options = {}) {
  const checks = [];
  const now = Number.isFinite(options.now) ? options.now : Date.now();

  checks.push(check(
    "source_active",
    product.sourceActive === true,
    "The marketplace product source must be confirmed active."
  ));

  checks.push(check(
    "product_rating",
    Number.isFinite(product.rating) && product.rating >= 4,
    "Verified product rating of at least 4.0 required."
  ));

  checks.push(check(
    "review_count",
    Number.isInteger(product.reviewCount) && product.reviewCount >= 50,
    "At least 50 verified customer reviews required."
  ));

  checks.push(check(
    "seller_rating",
    Number.isFinite(product.sellerPositiveRating) && product.sellerPositiveRating >= 85,
    "Verified seller rating of at least 85% required."
  ));

  checks.push(check(
    "seller_history",
    Number.isInteger(product.sellerMonthsSelling) && product.sellerMonthsSelling >= 6,
    "At least six months of verified seller history required."
  ));

  const network = String(product.network || "").toLowerCase();
  const acceptedBadges = ACCEPTED_BADGES[network] || [];
  const badgeCapabilityVerified = product.badgeCapabilityVerified === true;
  const badgeCheckAvailable = product.badgeCheckAvailable;

  // Known badge-enabled networks must supply a recognised badge. For other
  // networks, absence of a badge is acceptable only when the source explicitly
  // verifies that the marketplace does not expose a badge check.
  const badgePassed = badgeCapabilityVerified && (
    acceptedBadges.length > 0
      ? badgeCheckAvailable === true &&
        Array.isArray(product.trustBadges) &&
        product.trustBadges.some((badge) =>
          acceptedBadges.includes(String(badge).trim().toLowerCase())
        )
      : badgeCheckAvailable === false
  );

  checks.push(check(
    "trust_badge",
    badgePassed,
    acceptedBadges.length > 0
      ? "A recognised badge must be verified for this badge-enabled marketplace."
      : "Badge availability must be explicitly verified; an unavailable badge check must be documented by the source."
  ));

  const terms = product.affiliateProgramTerms;
  const termsReviewedAt = Date.parse(terms?.reviewedAt || "");
  const termsExpiresAt = terms?.expiresAt ? Date.parse(terms.expiresAt) : null;
  const termsPassed = terms?.verified === true &&
    validUrl(terms.sourceUrl) &&
    Number.isFinite(termsReviewedAt) &&
    termsReviewedAt <= now &&
    (termsExpiresAt === null || (Number.isFinite(termsExpiresAt) && termsExpiresAt > now)) &&
    Array.isArray(terms.serviceableCountryCodes) &&
    terms.serviceableCountryCodes.includes(String(targetCountry || "").toUpperCase());
  checks.push(check(
    "affiliate_program_terms",
    termsPassed,
    "Current verified advertiser terms must explicitly authorise the selected destination country."
  ));

  checks.push(check(
    "advertiser_country_approval",
    product.advertiserCountryApproved === true,
    "A current verified advertiser service-area approval is required for this country."
  ));

  const productMatchPassed = network !== "jumia" ||
    (product.productMatchStatus === "matched" &&
      Number.isFinite(Date.parse(product.productMatchVerifiedAt || "")) &&
      Date.parse(product.productMatchVerifiedAt) <= now);
  checks.push(check(
    "product_identity_match",
    productMatchPassed,
    "Jumia offers must have a verified matching marketplace product identity."
  ));

  const allHistory = Array.isArray(product.priceHistory) ? product.priceHistory : [];
  const datedHistory = allHistory
    .map((entry) => ({ entry, observedAt: Date.parse(entry?.observedAt || "") }))
    .filter((item) => Number.isFinite(item.observedAt) && item.observedAt <= now)
    .sort((a, b) => b.observedAt - a.observedAt);

  // The newest observation wins even if it is unverified. This prevents an
  // older verified price from hiding a newer failed or suspicious observation.
  const newest = datedHistory[0] || null;
  const newestObservation = newest?.entry || null;
  const newestObservedAt = newest?.observedAt ?? NaN;

  const currentPriceEvidencePassed =
    !!newestObservation &&
    newestObservation.verified === true &&
    newestObservation.price === product.currentPrice &&
    newestObservation.currency === product.currency &&
    newestObservedAt <= now &&
    now - newestObservedAt <= 6 * 60 * 60 * 1000 &&
    isFreshEvidence(newestObservation, now) &&
    validUrl(newestObservation.evidenceUrl);

  // Only observations strictly older than the latest observation are used
  // to establish the reference price. The current price is never part of its
  // own discount baseline.
  const priorVerifiedPrices = datedHistory
    .filter((item) => item.observedAt < newestObservedAt)
    .map((item) => item.entry)
    .filter((entry) => isValidHistoricalPrice(entry, now, product.currency))
    .map((entry) => entry.price);

  const referencePrice = median(priorVerifiedPrices);
  let pricePassed =
    Number.isFinite(product.currentPrice) &&
    product.currentPrice > 0 &&
    currentPriceEvidencePassed &&
    priorVerifiedPrices.length >= 2 &&
    Number.isFinite(referencePrice) &&
    referencePrice > 0;

  let priceReason = "A current verified price from the last six hours and at least two earlier verified comparable prices are required.";
  if (pricePassed && Number.isFinite(product.claimedDiscountPercent)) {
    const actualDiscount = ((referencePrice - product.currentPrice) / referencePrice) * 100;
    if (
      product.claimedDiscountPercent < 0 ||
      product.claimedDiscountPercent > actualDiscount + 1
    ) {
      pricePassed = false;
      priceReason = "Advertised discount exceeds the discount supported by earlier verified price history.";
    }
  }
  if (pricePassed) {
    priceReason = "Current price is verified; discount comparison excludes the current observation.";
  }

  checks.push(check("genuine_price", pricePassed, priceReason));

  const market = Array.isArray(product.countryOffers)
    ? product.countryOffers.find((offer) =>
        String(offer.countryCode).toUpperCase() === String(targetCountry || "").toUpperCase()
      )
    : undefined;
  const marketPassed =
    !!market &&
    market.verified === true &&
    market.inStock === true &&
    market.deliverable === true &&
    market.taxImportVerified === true &&
    isFreshEvidence(market, now) &&
    validUrl(market.evidenceUrl);

  checks.push(check(
    "stock_and_delivery",
    marketPassed,
    "Verified stock, delivery, tax and import status for the selected country are required."
  ));

  const imagesPassed =
    Array.isArray(product.images) &&
    product.images.some((image) =>
      validUrl(image.url) &&
      image.verified === true &&
      image.relevant === true &&
      image.authorized === true &&
      typeof image.attributionText === "string" &&
      image.attributionText.trim().length > 0 &&
      isFreshEvidence(image, now) &&
      validUrl(image.evidenceUrl)
    );
  checks.push(check(
    "product_images",
    imagesPassed,
    "At least one current, relevant, authorised image with source evidence and attribution is required."
  ));

  const descriptionPassed =
    typeof product.description === "string" &&
    product.description.trim().length > 0 &&
    product.descriptionVerified === true &&
    product.descriptionEvidenceFresh === true &&
    validUrl(product.descriptionEvidenceUrl);
  checks.push(check(
    "product_description",
    descriptionPassed,
    "A non-empty description matching current verified source evidence is required."
  ));

  const affiliatePassed =
    validUrl(product.affiliateUrl) &&
    product.affiliateLinkVerified === true &&
    product.affiliateAccountActive === true &&
    product.affiliateProgramActive === true;
  checks.push(check(
    "affiliate_link",
    affiliatePassed,
    "A validated affiliate URL connected to an active affiliate program and account is required."
  ));

  const marketPricePassed =
    !!market &&
    market.verified === true &&
    Number.isFinite(market.price) &&
    market.price > 0 &&
    /^[A-Z]{3}$/.test(market.currency || "") &&
    market.price === product.currentPrice &&
    market.currency === product.currency;
  checks.push(check(
    "market_price",
    marketPricePassed,
    "The verified country offer price and currency must match the current verified offer."
  ));

  const failures = checks.filter((item) => !item.passed);
  return {
    eligible: failures.length === 0,
    status: failures.length === 0 ? "approved_for_publication_review" : "rejected_or_held",
    checks,
    failures,
  };
}
