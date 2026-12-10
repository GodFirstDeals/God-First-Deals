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

export function validateProduct(product, targetCountry, options = {}) {
  const checks = [];
  const now = Number.isFinite(options.now) ? options.now : Date.now();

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
  const badgePassed =
    product.badgeCapabilityVerified === true &&
    Array.isArray(product.trustBadges) &&
    product.trustBadges.some((badge) =>
      acceptedBadges.includes(String(badge).trim().toLowerCase())
    );

  checks.push(check(
    "trust_badge",
    badgePassed,
    "A recognised marketplace trust badge must be verified."
  ));

  const allHistory = Array.isArray(product.priceHistory) ? product.priceHistory : [];
  const newestObservation = allHistory
    .filter((entry) => Number.isFinite(Date.parse(entry.observedAt || "")))
    .sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt))[0];

  const recentLatestPrice =
    !!newestObservation &&
    newestObservation.verified === true &&
    Number.isFinite(Date.parse(newestObservation.observedAt)) &&
    now - Date.parse(newestObservation.observedAt) >= 0 &&
    now - Date.parse(newestObservation.observedAt) <= 6 * 60 * 60 * 1000 &&
    isFreshEvidence(newestObservation, now) &&
    validUrl(newestObservation.evidenceUrl);

  const history = allHistory.filter((entry) =>
    Number.isFinite(entry.price) &&
    entry.price > 0 &&
    entry.verified === true &&
    entry.currency === product.currency &&
    isFreshEvidence(entry, now) &&
    validUrl(entry.evidenceUrl)
  );
  const prices = history.map((entry) => entry.price).sort((a, b) => a - b);
  const median = prices.length
    ? prices.length % 2
      ? prices[Math.floor(prices.length / 2)]
      : (prices[prices.length / 2 - 1] + prices[prices.length / 2]) / 2
    : null;

  let pricePassed =
    Number.isFinite(product.currentPrice) &&
    product.currentPrice > 0 &&
    Number.isFinite(median) &&
    prices.length >= 2 &&
    recentLatestPrice &&
    newestObservation.currency === product.currency &&
    newestObservation.price === product.currentPrice;

  let priceReason = "Two verified comparable prices and a current verified price observation from the last six hours are required.";
  if (pricePassed && Number.isFinite(product.claimedDiscountPercent)) {
    const actualDiscount = ((median - product.currentPrice) / median) * 100;
    if (
      product.claimedDiscountPercent < 0 ||
      product.claimedDiscountPercent > actualDiscount + 1
    ) {
      pricePassed = false;
      priceReason = "Advertised discount is not supported by verified price history.";
    }
  }
  if (pricePassed) priceReason = "Current price and comparable price history are verified.";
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
