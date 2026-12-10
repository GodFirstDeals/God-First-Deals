const ALLOWED_PRODUCT_HOSTS = new Set(["www.jumia.com.ng"]);
const ALLOWED_AFFILIATE_HOSTS = new Set(["jmia.io", "jforce.jumia.com.ng"]);

function parseHttpsUrl(value, allowedHosts) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      !allowedHosts.has(url.hostname.toLowerCase()) ||
      url.username ||
      url.password ||
      url.port
    ) return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * Prepare one manually generated JForce link for later administrator review.
 *
 * URL syntax and allowed host checks do not prove that JForce issued the link,
 * that it redirects to the intended SKU, or that tracking is functional.
 * This adapter performs no network requests and writes nothing to the database.
 */
export function prepareJumiaManualAffiliateLink(input) {
  const errors = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {
      accepted: false,
      errors: ["Input must be an object."],
      record: null,
      writesPerformed: false,
      publicationEnabled: false,
    };
  }

  const sku = typeof input.sku === "string" ? input.sku.trim().toUpperCase() : "";
  if (!/^[A-Z0-9][A-Z0-9_-]{4,63}$/.test(sku)) {
    errors.push("sku must contain 5 to 64 letters, numbers, underscores or hyphens.");
  }

  const productUrl = parseHttpsUrl(input.productUrl, ALLOWED_PRODUCT_HOSTS);
  if (!productUrl || productUrl.pathname === "/") {
    errors.push("productUrl must be a product page on https://www.jumia.com.ng.");
  }

  const affiliateUrl = parseHttpsUrl(input.affiliateUrl, ALLOWED_AFFILIATE_HOSTS);
  if (!affiliateUrl || affiliateUrl.pathname === "/") {
    errors.push("affiliateUrl must be a product-specific HTTPS JForce short or affiliate link.");
  }

  if (input.productTitle !== undefined &&
      (typeof input.productTitle !== "string" || input.productTitle.trim().length > 180)) {
    errors.push("productTitle must be text no longer than 180 characters.");
  }

  if (errors.length || !productUrl || !affiliateUrl) {
    return {
      accepted: false,
      errors,
      record: null,
      writesPerformed: false,
      publicationEnabled: false,
    };
  }

  return {
    accepted: true,
    network: "jumia",
    countryCode: "NG",
    currency: "NGN",
    record: {
      externalProductId: sku,
      sku,
      productTitle: typeof input.productTitle === "string" && input.productTitle.trim()
        ? input.productTitle.trim()
        : null,
      productUrl: productUrl.toString(),
      affiliateUrl: affiliateUrl.toString(),
      affiliateLinkStatus: "unchecked",
      productMatchStatus: "unverified",
      importState: "prepared_draft_only",
      sourceEvidenceStatus: "unverified",
      warnings: [
        "The affiliate URL host and syntax are accepted, but link ownership and tracking have not been verified.",
        "The short link has not been followed; destination-to-SKU matching remains unverified.",
        "Product price, seller, images, description, stock and country fulfilment require separate evidence checks.",
      ],
    },
    writesPerformed: false,
    publicationEnabled: false,
  };
}
