const REQUIRED_METHODS = ["discoverProducts", "refreshOffer", "validateAffiliateLink"];

export function assertAuthorisedProvider(provider) {
  if (!provider || typeof provider !== "object") throw new Error("Marketplace provider is required.");
  if (!["api", "feed"].includes(provider.accessMode)) {
    throw new Error("Only marketplace-authorised API or feed connectors are permitted.");
  }
  if (provider.authorisationStatus !== "approved") {
    throw new Error("Marketplace connector is not marked as approved.");
  }
  if (!provider.programId || !provider.accountId) {
    throw new Error("Affiliate programme and account identifiers are required.");
  }
  for (const method of REQUIRED_METHODS) {
    if (typeof provider[method] !== "function") {
      throw new Error("Marketplace connector is missing required method: " + method);
    }
  }
  return true;
}

export function assertBatchLimit(limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw new Error("Batch limit must be an integer between 1 and 500.");
  }
}
