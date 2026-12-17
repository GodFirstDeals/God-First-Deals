import { assertAuthorisedProvider, assertBatchLimit } from "./connectors/provider-contract.js";

/**
 * Provider-neutral sourcing cycle.
 * It only stages drafts; final publication remains a separate server-side,
 * evidence-rechecking operation and is never performed by this worker.
 */
export async function runSourcingCycle({
  provider,
  store,
  validateCandidate,
  now = new Date().toISOString(),
  targetCount = 50,
}) {
  assertAuthorisedProvider(provider);
  assertBatchLimit(targetCount);
  if (!store || typeof store.beginJob !== "function" ||
      typeof store.stageDraft !== "function" ||
      typeof store.finishJob !== "function") {
    throw new Error("A persistent autobot job store is required.");
  }
  if (typeof validateCandidate !== "function") {
    throw new Error("A server-side candidate validator is required.");
  }

  const job = await store.beginJob({
    provider: provider.name,
    jobType: "sourcing",
    startedAt: now,
    targetCount,
  });
  let recordsRead = 0;
  let recordsCreated = 0;
  let recordsUpdated = 0;
  let recordsFailed = 0;
  let eligibleCount = 0;
  const held = [];

  try {
    for await (const candidate of provider.discoverProducts({ limit: targetCount, now })) {
      recordsRead += 1;
      try {
        if (!candidate || typeof candidate.externalProductId !== "string" ||
            !candidate.externalProductId.trim()) {
          throw new Error("Candidate has no stable marketplace product identifier.");
        }
        const affiliate = await provider.validateAffiliateLink(candidate);
        if (affiliate?.valid !== true || typeof affiliate.url !== "string" ||
            !/^https:\/\//i.test(affiliate.url)) {
          throw new Error("An approved, validated affiliate tracking URL is required before staging.");
        }
        const validation = await validateCandidate(candidate, affiliate, { now, provider });
        const staged = await store.stageDraft({
          runId: job.id,
          connectorId: provider.connectorId ?? null,
          candidate,
          affiliate,
          validation,
          provider: provider.name,
          programId: provider.programId,
          accountId: provider.accountId,
          idempotencyKey: [provider.name, provider.programId, provider.accountId, candidate.externalProductId].join(":"),
          status: "draft",
          publish: false,
          observedAt: now,
        });
        if (staged?.created) recordsCreated += 1;
        else if (staged?.updated) recordsUpdated += 1;
        if (validation?.eligible === true) eligibleCount += 1;
        if (!validation?.eligible) {
          held.push({
            externalProductId: candidate.externalProductId,
            failures: validation?.failures ?? ["Candidate did not pass the complete quality gate."],
          });
        }
      } catch (error) {
        recordsFailed += 1;
        held.push({
          externalProductId: candidate?.externalProductId ?? null,
          failures: [String(error?.message ?? error)],
        });
      }
    }

    const report = {
      jobId: job.id,
      jobType: "sourcing",
      provider: provider.name,
      targetCount,
      recordsRead,
      recordsCreated,
      recordsUpdated,
      recordsFailed,
      eligibleCount,
      shortfall: Math.max(0, targetCount - eligibleCount),
      targetMet: eligibleCount >= targetCount,
      held,
      completedAt: new Date().toISOString(),
      publicationPerformed: false,
    };
    await store.finishJob(job.id, report);
    return report;
  } catch (error) {
    await store.finishJob(job.id, {
      jobType: "sourcing",
      provider: provider.name,
      recordsRead,
      recordsCreated,
      recordsUpdated,
      recordsFailed,
      failed: true,
      error: String(error?.message ?? error),
      completedAt: new Date().toISOString(),
      publicationPerformed: false,
    });
    throw error;
  }
}

/**
 * Refreshes prices only through an approved provider. The persistence layer
 * must append immutable price observations and never overwrite price history.
 */
export async function runPriceRefresh({ provider, store, offers, now = new Date().toISOString() }) {
  assertAuthorisedProvider(provider);
  if (!store || typeof store.appendPriceObservation !== "function") {
    throw new Error("An immutable price-history store is required.");
  }
  const results = [];
  for (const offer of offers ?? []) {
    try {
      const observation = await provider.refreshOffer(offer, { now });
      if (!observation || observation.verified !== true ||
          !Number.isFinite(Number(observation.price)) ||
          Number(observation.price) <= 0 ||
          observation.currency !== offer.currency ||
          typeof observation.evidenceUrl !== "string" ||
          !/^https?:\/\//i.test(observation.evidenceUrl) ||
          !Number.isFinite(Date.parse(observation.observedAt ?? now)) ||
          Date.parse(observation.observedAt ?? now) > Date.parse(now)) {
        throw new Error("Price observation lacks current verified price, currency or source evidence.");
      }
      await store.appendPriceObservation({
        offerId: offer.id,
        price: Number(observation.price),
        currency: observation.currency,
        observedAt: observation.observedAt ?? now,
        evidenceUrl: observation.evidenceUrl,
        verificationStatus: "verified",
      });
      results.push({ offerId: offer.id, refreshed: true });
    } catch (error) {
      results.push({ offerId: offer?.id ?? null, refreshed: false, error: String(error?.message ?? error) });
    }
  }
  return {
    provider: provider.name,
    jobType: "price_refresh",
    attempted: results.length,
    refreshed: results.filter((item) => item.refreshed).length,
    failed: results.filter((item) => !item.refreshed).length,
    results,
    completedAt: new Date().toISOString(),
  };
}
