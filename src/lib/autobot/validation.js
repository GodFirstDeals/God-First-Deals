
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

export function validateProduct(product, targetCountry) {
  const checks = [];

  // 1. Product rating
  checks.push(check(
    "product_rating",
    Number.isFinite(product.rating) && product.rating >= 4,
    "Verified product rating of at least 4.0 required."
  ));

  // 2. Minimum customer reviews
  checks.push(check(
    "review_count",
    Number.isInteger(product.reviewCount) &&
      product.reviewCount >= 50,
    "At least 50 verified customer reviews required."
  ));

  // 3. Seller positive rating
  checks.push(check(
    "seller_rating",
    Number.isFinite(product.sellerPositiveRating) &&
      product.sellerPositiveRating >= 85,
    "Verified seller rating of at least 85% required."
  ));

  // 4. Seller history
  checks.push(check(
    "seller_history",
    Number.isFinite(product.sellerMonthsSelling) &&
      product.sellerMonthsSelling >= 6,
    "At least six months of verified seller history required."
  ));

  // 5. Marketplace trust badge
  const network = String(product.network || "").toLowerCase();
  const acceptedBadges = ACCEPTED_BADGES[network];

  let badgePassed = false;
  let badgeReason = "Trust-badge information is missing or unverified.";

  if (
    product.badgeCapabilityVerified === true &&
    product.trustBadgeCheckAvailable === false
  ) {
    badgePassed = true;
    badgeReason = "Marketplace has no applicable badge-check facility.";
  } else if (
    acceptedBadges &&
    product.badgeCapabilityVerified === true &&
    Array.isArray(product.trustBadges)
  ) {
    badgePassed = product.trustBadges.some(badge =>
      acceptedBadges.includes(String(badge).toLowerCase())
    );

    badgeReason = badgePassed
      ? "Recognised marketplace badge verified."
      : "Required recognised trust badge not found.";
  }

  checks.push(check("trust_badge", badgePassed, badgeReason));

  // 6. Genuine price and discount history
  const history = Array.isArray(product.priceHistory)
    ? product.priceHistory.filter(entry =>
        Number.isFinite(entry.price) &&
        entry.price > 0 &&
        entry.verified === true &&
        entry.currency === product.currency
      )
    : [];

  const prices = history.map(entry => entry.price).sort((a, b) => a - b);

  const median = prices.length
    ? prices.length % 2
      ? prices[Math.floor(prices.length / 2)]
      : (prices[prices.length / 2 - 1] + prices[prices.length / 2]) / 2
    : null;

  let pricePassed =
    Number.isFinite(product.currentPrice) &&
    product.currentPrice > 0 &&
    Number.isFinite(median) &&
    prices.length >= 2;

  let priceReason =
    "Verified current price and at least two comparable historical prices required.";

  if (pricePassed) {
    priceReason = "Price history verified.";

    if (Number.isFinite(product.claimedDiscountPercent)) {
      const actualDiscount =
        ((median - product.currentPrice) / median) * 100;

      if (
        product.claimedDiscountPercent > 0 &&
        (actualDiscount <= 0 ||
          product.claimedDiscountPercent > actualDiscount + 1)
      ) {
        pricePassed = false;
        priceReason = "Advertised discount is not supported by price history.";
      }
    }
  }

  checks.push(check("genuine_price", pricePassed, priceReason));

  // 7. Stock and delivery to selected country
  const market = Array.isArray(product.countryOffers)
    ? product.countryOffers.find(offer =>
        String(offer.countryCode).toUpperCase() ===
        String(targetCountry || "").toUpperCase()
      )
    : undefined;

  const marketPassed =
    !!market &&
    market.verified === true &&
    market.inStock === true &&
    market.deliverable === true;

  checks.push(check(
    "stock_and_delivery",
    marketPassed,
    "Verified stock and delivery to the selected country required."
  ));

  // Additional publication requirements: images
  const imagesPassed =
    Array.isArray(product.images) &&
    product.images.length > 0 &&
    product.images.every(image =>
      validUrl(image.url) &&
      image.verified === true &&
      image.relevant === true
    );

  checks.push(check(
    "product_images",
    imagesPassed,
    "At least one relevant, verified image with a valid URL required."
  ));

  // Verified product description
  const descriptionPassed =
    typeof product.description === "string" &&
    product.description.trim().length > 0 &&
    product.descriptionVerified === true;

  checks.push(check(
    "product_description",
    descriptionPassed,
    "A description based on verified product information is required."
  ));

  // Validated affiliate link
  const affiliatePassed =
    validUrl(product.affiliateUrl) &&
    product.affiliateLinkVerified === true;

  checks.push(check(
    "affiliate_link",
    affiliatePassed,
    "A valid, verified affiliate tracking link is required."
  ));

  // Verified country-specific price and currency
  const marketPricePassed =
    !!market &&
    market.verified === true &&
    Number.isFinite(market.price) &&
    market.price > 0 &&
    /^[A-Z]{3}$/.test(market.currency || "");

  checks.push(check(
    "market_price",
    marketPricePassed,
    "Verified local price and currency required."
  ));

  const failures = checks.filter(item => !item.passed);

  return {
    eligible: failures.length === 0,
    status: failures.length === 0
      ? "approved_for_publication_review"
      : "rejected_or_held",
    checks,
    failures,
  };
}
