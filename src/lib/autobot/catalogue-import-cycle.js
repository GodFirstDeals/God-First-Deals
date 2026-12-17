import { buildAutobotCataloguePayload } from "./catalogue-payload.js";

export async function runStagedCatalogueImportCycle({
  store,
  buildEvidencePack,
  limit = 10,
  now = new Date().toISOString(),
  publicationEnabled = false,
}) {
  if (!store ||
      typeof store.claimStagedCandidates !== "function" ||
      typeof store.getDestinationCountry !== "function" ||
      typeof store.importStagedCandidate !== "function" ||
      typeof store.holdStagedCandidate !== "function") {
    throw new Error("A complete private autobot catalogue store is required.");
  }
  if (typeof buildEvidencePack !== "function") {
    throw new Error("An independent evidence-pack builder is required.");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 25) {
    throw new Error("Import batch limit must be between 1 and 25.");
  }
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error("Import cycle time must be a valid date.");
  if (publicationEnabled !== true) {
    return {
      status: "disabled",
      claimed: 0,
      published: 0,
      held: 0,
      results: [],
      publicationPerformed: false,
      completedAt: new Date(nowMs).toISOString(),
    };
  }

  /** @type {Array<Record<string, any>>} */
  const claimed = await store.claimStagedCandidates(limit);
  /** @type {Array<Record<string, any>>} */
  const results = [];

  for (const stage of claimed) {
    try {
      if (!stage?.id || !stage.candidate_data || !stage.affiliate_data) {
        throw new Error("Staged candidate is missing its original marketplace or affiliate data.");
      }
      const destinationCountry = await store.getDestinationCountry(stage.candidate_data.countryCode);
      const evidence = await buildEvidencePack(stage, { store, now });
      const payload = buildAutobotCataloguePayload({
        candidate: stage.candidate_data,
        affiliate: stage.affiliate_data,
        evidence,
        destinationCountry,
        now: nowMs,
      });
      if (typeof store.findExistingProductBySource !== "function" ||
          typeof store.extendExistingProductCountryOffer !== "function") {
        throw new Error("Existing-product country-offer support is required for an enabled import cycle.");
      }
      const existingProductId = await store.findExistingProductBySource({
        programId: stage.program_id,
        externalProductId: stage.external_product_id,
      });
      const outcome = existingProductId
        ? await store.extendExistingProductCountryOffer({
            stagingId: stage.id,
            productId: existingProductId,
            payload,
          })
        : await store.importStagedCandidate({
            stagingId: stage.id,
            payload,
          });
      results.push({
        stagingId: stage.id,
        status: outcome?.status ?? "unknown",
        productId: outcome?.product_id ?? null,
        reason: outcome?.reason ?? null,
      });
    } catch (error) {
      const reason = String(error?.message ?? error);
      try {
        await store.holdStagedCandidate({ stagingId: stage.id, reason });
        results.push({ stagingId: stage.id, status: "held", reason });
      } catch (holdError) {
        results.push({
          stagingId: stage?.id ?? null,
          status: "lease_recovery_required",
          reason,
          holdError: String(holdError?.message ?? holdError),
        });
      }
    }
  }

  return {
    claimed: claimed.length,
    published: results.filter((item) => item.status === "published").length,
    held: results.filter((item) => item.status === "held").length,
    failedToRecordHold: results.filter((item) => item.status === "lease_recovery_required").length,
    results,
    publicationPerformed: results.some((item) => item.status === "published"),
    completedAt: new Date(nowMs).toISOString(),
  };
}
