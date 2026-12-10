const JUMIA_HOST = "www.jumia.com.ng";

function parseProductUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== JUMIA_HOST ||
        url.username || url.password || url.port) return null;
    return url;
  } catch {
    return null;
  }
}

function extractProductId(url) {
  const match = url.pathname.match(/-((?:mpg|[a-z]{2,5})[a-z0-9]{5,})\.html$/i);
  return match ? match[1].toLowerCase() : null;
}

/**
 * Compares a candidate URL with a destination already resolved by a trusted,
 * protected server-side verifier. This pure function performs no network IO.
 */
export function compareJumiaProductDestination(candidateUrl, resolvedDestinationUrl) {
  const candidate = parseProductUrl(candidateUrl);
  const destination = parseProductUrl(resolvedDestinationUrl);
  if (!candidate || !destination) {
    return { status: "rejected", matches: false, reason: "Both URLs must be HTTPS Jumia Nigeria product pages." };
  }
  const expected = extractProductId(candidate);
  const actual = extractProductId(destination);
  if (!expected || !actual) {
    return { status: "unverified", matches: false, reason: "A stable Jumia product identifier could not be extracted." };
  }
  if (expected !== actual) {
    return { status: "rejected", matches: false, reason: "The affiliate link resolves to a different Jumia product." };
  }
  return { status: "matched", matches: true, productId: expected };
}

/**
 * Fail-closed queue decision. A short URL alone can never be marked matched.
 * @param {{ candidateUrl: string, affiliateUrl: string, resolvedDestinationUrl?: string | null }} input
 */
export function assessJumiaManualLink({ candidateUrl, affiliateUrl, resolvedDestinationUrl = null }) {
  if (typeof affiliateUrl !== "string") {
    return { accepted: false, status: "rejected", reason: "A JForce affiliate link is required." };
  }
  let affiliate;
  try {
    affiliate = new URL(affiliateUrl);
  } catch {
    return { accepted: false, status: "rejected", reason: "Affiliate link is not a valid URL." };
  }
  if (affiliate.protocol !== "https:" ||
      !["jmia.io", "jforce.jumia.com.ng"].includes(affiliate.hostname.toLowerCase()) ||
      affiliate.username || affiliate.password || affiliate.port || affiliate.pathname === "/") {
    return { accepted: false, status: "rejected", reason: "Affiliate link must use an approved HTTPS JForce host and contain a product path." };
  }
  if (!resolvedDestinationUrl) {
    return { accepted: true, status: "awaiting_destination_verification", matches: false,
      reason: "Link received, but its destination has not been verified. It cannot be approved or published." };
  }
  const match = compareJumiaProductDestination(candidateUrl, resolvedDestinationUrl);
  if (!match.matches) return { accepted: false, ...match };
  return { accepted: true, status: "matched_pending_tracking_verification", matches: true, productId: match.productId,
    reason: "Product destination matches. Affiliate tracking still requires separate verification." };
}
