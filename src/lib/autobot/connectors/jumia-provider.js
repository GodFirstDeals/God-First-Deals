import { prepareJumiaFeedBatch } from "../jumia-feed-adapter.js";
import { assertAuthorisedProvider } from "./provider-contract.js";

function required(value, label) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(label + " is required.");
  }
  return value.trim();
}

function exactHttpsUrl(value, label) {
  const text = required(value, label);
  let parsed;
  try { parsed = new URL(text); } catch { throw new Error(label + " must be a valid HTTPS URL."); }
  if (parsed.protocol !== "https:") throw new Error(label + " must use HTTPS.");
  return parsed.toString();
}

/**
 * Builds a Jumia partner-feed provider around an explicitly injected,
 * authorised feed client. This module does not scrape or guess endpoints.
 * The injected functions must use credentials and endpoints approved by Jumia.
 */
export function createJumiaFeedProvider(config) {
  if (!config || typeof config !== "object") throw new Error("Jumia connector configuration is required.");
  const feedUrl = exactHttpsUrl(config.feedUrl, "Configured Jumia feed URL");
  const countryCode = required(config.countryCode, "Destination country").toUpperCase();
  if (!/^[A-Z]{2}$/.test(countryCode)) throw new Error("Destination country must be an ISO alpha-2 code.");
  const programId = required(config.programId, "Affiliate programme ID");
  const accountId = required(config.accountId, "Affiliate account ID");
  const connectorId = required(config.connectorId, "Connector ID");
  if (config.authorisationStatus !== "approved") throw new Error("Jumia feed access must be explicitly approved.");
  if (config.accessMode !== "feed") throw new Error("Jumia connector must use the approved feed access mode.");
  if (typeof config.fetchFeed !== "function") throw new Error("An approved Jumia feed client is required.");
  if (typeof config.validateAffiliateLink !== "function") throw new Error("An affiliate-link validation service is required.");
  if (typeof config.refreshOffer !== "function") throw new Error("An approved Jumia price-refresh client is required.");

  const provider = {
    name: "jumia",
    accessMode: "feed",
    authorisationStatus: config.authorisationStatus,
    programId,
    accountId,
    connectorId,

    /** @param {{ limit?: number, now?: string }} options */
    async *discoverProducts(options = /** @type {{ limit?: number, now?: string }} */ ({})) {
      const { limit, now } = options;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 500) {
        throw new Error("Jumia feed batch limit must be between 1 and 500.");
      }
      const feed = await config.fetchFeed({ feedUrl, countryCode, limit });
      if (!feed || feed.feed_url !== feedUrl) {
        throw new Error("Returned feed URL does not exactly match the approved configured endpoint.");
      }
      const batch = prepareJumiaFeedBatch(feed, { now: now ? Date.parse(now) : Date.now() });
      if (!batch.accepted) throw new Error("Jumia feed envelope rejected: " + (batch.errors ?? []).join(" "));
      if (batch.countryCode !== countryCode) {
        throw new Error("Jumia feed country does not match the connector's configured country.");
      }
      for (const item of batch.records.slice(0, limit)) {
        yield {
          ...item,
          network: "jumia",
          externalProductId: item.externalProductId,
          productUrl: item.productUrl,
          affiliateUrl: item.affiliateUrl,
          countryCode: item.countryCode,
          // Parser output deliberately remains unverified until independent
          // evidence checks in the server-side validation pipeline.
        };
      }
    },

    async validateAffiliateLink(candidate) {
      return config.validateAffiliateLink(candidate, { programId, accountId, countryCode });
    },

    async refreshOffer(offer, options) {
      return config.refreshOffer(offer, { ...options, countryCode, programId, accountId });
    },
  };

  assertAuthorisedProvider(provider);
  return provider;
}
