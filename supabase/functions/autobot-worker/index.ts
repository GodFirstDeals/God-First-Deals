// @ts-nocheck
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.0";
import { getCjConnectionSummary, inspectCjProductSearchSchema, discoverCjFeedCategories, importCjProductFeed, cjCandidateIdempotencyKey } from "./cj-client.js";

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://godfirstdeals.com",
  "Access-Control-Allow-Headers": "content-type, x-autobot-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const expectedSecret = Deno.env.get("AUTOBOT_CRON_SECRET");
  const providedSecret = req.headers.get("x-autobot-secret");
  if (!expectedSecret || !providedSecret) {
    return json({ error: "Autobot scheduler secret is not configured." }, 503);
  }
  const enc = new TextEncoder();
  const [expected, provided] = [enc.encode(expectedSecret), enc.encode(providedSecret)];
  let diff = expected.length ^ provided.length;
  for (let i = 0; i < Math.max(expected.length, provided.length); i++) {
    diff |= (expected[i] ?? 0) ^ (provided[i] ?? 0);
  }
  if (diff !== 0) return json({ error: "Unauthorized" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) return json({ error: "Worker service configuration is incomplete." }, 503);
  const db = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  let payload: { jobType?: string };
  try { payload = await req.json(); } catch { return json({ error: "Expected JSON request body." }, 400); }
  const jobType = payload.jobType;
  if (jobType !== "sourcing" && jobType !== "price_refresh" && jobType !== "cj_connection_test" && jobType !== "cj_product_schema_test" && jobType !== "cj_product_import_preview" && jobType !== "cj_product_feed_readonly_test" && jobType !== "cj_category_discovery_readonly") {
    return json({ error: "jobType must be sourcing, price_refresh, cj_connection_test, cj_product_schema_test, cj_product_import_preview, or cj_product_feed_readonly_test, or cj_category_discovery_readonly." }, 400);
  }


  if (jobType === "cj_product_schema_test") {
    try {
      const result = await inspectCjProductSearchSchema({ token: Deno.env.get("CJ_API_TOKENS") });
      return json(result);
    } catch (error) {
      return json({ status: "schema_inspection_failed", error: String(error?.message ?? error).slice(0, 300), readOnly: true }, 502);
    }
  }




  if (jobType === "cj_category_discovery_readonly") {
    const feedId = String(payload.feedId ?? "");
    const advertiserId = String(payload.advertiserId ?? "");
    const programId = String(payload.programId ?? "");
    const targetCountry = String(payload.targetCountry ?? "").toUpperCase();
    if (!/^\\d+$/.test(feedId) || !/^\\d+$/.test(advertiserId) ||
        !/^[0-9a-f-]{36}$/i.test(programId) || !/^[A-Z]{2}$/.test(targetCountry)) {
      return json({ status: "invalid_request", reason: "A feed, advertiser, programme and destination country are required.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 400);
    }
    const { data: program, error: programError } = await db.from("affiliate_programs")
      .select("id,network,is_active").eq("id", programId).maybeSingle();
    if (programError) return json({ status: "verification_failed", reason: "Unable to verify the CJ programme.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 500);
    if (!program || program.is_active !== true || String(program.network).toLowerCase() !== "cj") {
      return json({ status: "blocked", reason: "The selected CJ programme is not active.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 409);
    }
    const { data: terms, error: termsError } = await db.from("affiliate_program_terms")
      .select("verification_status,source_url,reviewed_at,expires_at,terms_data")
      .eq("affiliate_program_id", programId).maybeSingle();
    if (termsError) return json({ status: "verification_failed", reason: "Unable to verify current CJ advertiser terms.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 500);
    const reviewedAt = Date.parse(terms?.reviewed_at ?? "");
    const expiresAt = terms?.expires_at ? Date.parse(terms.expires_at) : null;
    let source;
    try { source = new URL(terms?.source_url ?? ""); } catch { source = null; }
    const rawCodes = terms?.terms_data?.serviceable_country_codes;
    const validCodes = Array.isArray(rawCodes) && rawCodes.length > 0 &&
      rawCodes.every((value) => typeof value === "string" && /^[A-Z]{2}$/.test(value));
    const allowlist = validCodes ? [...new Set(rawCodes)].sort() : [];
    if (terms?.verification_status !== "verified" || source?.protocol !== "https:" ||
        !Number.isFinite(reviewedAt) || reviewedAt > Date.now() || Date.now() - reviewedAt > 90 * 86400000 ||
        (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= Date.now())) ||
        !validCodes || allowlist.length !== rawCodes.length || !allowlist.includes(targetCountry)) {
      return json({ status: "blocked", reason: "Current verified advertiser terms do not authorise this exact destination country.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 409);
    }
    const { data: activeCountries, error: countryError } = await db.from("countries")
      .select("code").eq("is_active", true).in("code", allowlist);
    if (countryError) return json({ status: "verification_failed", reason: "Unable to verify the full active country directory.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 500);
    const active = new Set((activeCountries ?? []).map((row) => row.code));
    if (allowlist.some((code) => !active.has(code))) {
      return json({ status: "blocked", reason: "The full advertiser allowlist is not represented in the active country directory.", missingCountryCodes: allowlist.filter((code) => !active.has(code)), readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 409);
    }
    try {
      const summary = await getCjConnectionSummary({ token: Deno.env.get("CJ_API_TOKENS") });
      if (!(summary.advertisers ?? []).some((item) => item.advertiserId === advertiserId) ||
          !(summary.feeds ?? []).some((item) => item.feedId === feedId && item.advertiserId === advertiserId)) {
        return json({ status: "blocked", reason: "CJ does not currently confirm this joined advertiser owns the selected feed.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 409);
      }
      const result = await discoverCjFeedCategories({
        token: Deno.env.get("CJ_API_TOKENS"), feedId, advertiserId, targetCountry, limit: 50,
      });
      return json({ ...result, advertiserCountryAllowlist: allowlist }, 200);
    } catch (error) {
      return json({ status: "category_discovery_failed", error: String(error?.message ?? error).slice(0, 300), readOnly: true, databaseWritesPerformed: false, trackingClicksGenerated: false, publicationPerformed: false }, 502);
    }
  }

  if (jobType === "cj_product_feed_readonly_test") {
    const feedId = String(payload.feedId ?? "");
    const advertiserId = String(payload.advertiserId ?? "");
    const programId = String(payload.programId ?? "");
    const targetCountry = String(payload.targetCountry ?? "").toUpperCase();
    if (!/^\d+$/.test(feedId) || !/^\d+$/.test(advertiserId) ||
        !/^[0-9a-f-]{36}$/i.test(programId) || !/^[A-Z]{2}$/.test(targetCountry)) {
      return json({ status: "invalid_request", reason: "A feed, advertiser, programme and destination country are required.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 400);
    }

    // Read-only diagnostic: verify current programme terms and the complete
    // allowlist without requiring connector activation or an affiliate account.
    const { data: program, error: programError } = await db.from("affiliate_programs")
      .select("id,network,is_active").eq("id", programId).maybeSingle();
    if (programError) return json({ status: "verification_failed", reason: "Unable to verify the CJ programme.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 500);
    if (!program || !program.is_active || String(program.network).toLowerCase() !== "cj") {
      return json({ status: "blocked", reason: "The selected CJ programme is not active.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 409);
    }
    const { data: terms, error: termsError } = await db.from("affiliate_program_terms")
      .select("verification_status,source_url,reviewed_at,expires_at,terms_data")
      .eq("affiliate_program_id", programId).maybeSingle();
    if (termsError) return json({ status: "verification_failed", reason: "Unable to verify current CJ advertiser terms.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 500);
    const now = Date.now();
    const reviewedAt = Date.parse(terms?.reviewed_at ?? "");
    const expiresAt = terms?.expires_at ? Date.parse(terms.expires_at) : null;
    let termsSource;
    try { termsSource = new URL(terms?.source_url ?? ""); } catch { termsSource = null; }
    const rawCodes = terms?.terms_data?.serviceable_country_codes;
    const validCodes = Array.isArray(rawCodes) && rawCodes.length > 0 &&
      rawCodes.every((value) => typeof value === "string" && /^[A-Z]{2}$/.test(value));
    const allowlist = validCodes ? [...new Set(rawCodes)].sort() : [];
    if (terms?.verification_status !== "verified" || termsSource?.protocol !== "https:" ||
        !Number.isFinite(reviewedAt) || reviewedAt > now || now - reviewedAt > 90 * 24 * 60 * 60 * 1000 ||
        (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= now)) ||
        !validCodes || allowlist.length !== rawCodes.length || !allowlist.includes(targetCountry)) {
      return json({ status: "blocked", reason: "Current verified advertiser terms do not authorise this exact destination country.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 409);
    }
    const { data: activeCountries, error: countriesError } = await db.from("countries")
      .select("code").eq("is_active", true).in("code", allowlist);
    if (countriesError) return json({ status: "verification_failed", reason: "Unable to verify the complete active country directory.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 500);
    const activeCodes = new Set((activeCountries ?? []).map((item) => item.code));
    const missingCodes = allowlist.filter((code) => !activeCodes.has(code));
    if (missingCodes.length) {
      return json({ status: "blocked", reason: "The full advertiser allowlist is not represented in the active country directory.", missingCountryCodes: missingCodes, readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 409);
    }

    // Only administrator-verified mappings for this exact CJ programme/feed may be used.
    const { data: mappings, error: mappingError } = await db.from("affiliate_category_mappings")
      .select("source_category_id,google_product_category_id,site_category_id")
      .eq("network", "cj").eq("affiliate_program_id", programId)
      .eq("feed_id", feedId).eq("mapping_status", "verified");
    if (mappingError) return json({ status: "mapping_lookup_failed", reason: "Unable to load verified category mappings.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 500);
    const siteCategoryIds = [...new Set((mappings ?? []).map((row) => row.site_category_id))];
    const { data: siteCategories, error: categoryError } = siteCategoryIds.length
      ? await db.from("categories").select("id,slug").eq("is_active", true).in("id", siteCategoryIds)
      : { data: [], error: null };
    if (categoryError) return json({ status: "mapping_lookup_failed", reason: "Unable to verify mapped God First Deals categories.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 500);
    const activeCategoryById = new Map((siteCategories ?? []).map((row) => [row.id, row.slug]));
    const categoryMap = {};
    for (const mapping of mappings ?? []) {
      const slug = activeCategoryById.get(mapping.site_category_id);
      const taxonomyId = Number(mapping.google_product_category_id);
      if (!slug || !Number.isSafeInteger(taxonomyId) || taxonomyId < 0 ||
          String(mapping.source_category_id) !== String(taxonomyId) || categoryMap[String(taxonomyId)]) {
        return json({ status: "blocked", reason: "A verified category mapping is invalid, duplicated or points to an inactive site category.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 409);
      }
      categoryMap[String(taxonomyId)] = slug;
    }
    const categoryIds = Object.keys(categoryMap).map(Number);
    if (!categoryIds.length) {
      return json({ status: "category_mapping_required", reason: "No verified category mappings exist for this CJ feed. Add and verify taxonomy mappings in the admin panel before running the feed test.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 409);
    }

    let cjSummary;
    try {
      cjSummary = await getCjConnectionSummary({ token: Deno.env.get("CJ_API_TOKENS") });
    } catch (error) {
      return json({ status: "connection_failed", error: String(error?.message ?? error).slice(0, 250), readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 502);
    }
    const joined = (cjSummary.advertisers ?? []).some((item) => item.advertiserId === advertiserId);
    const feed = (cjSummary.feeds ?? []).some((item) => item.feedId === feedId && item.advertiserId === advertiserId);
    if (!joined || !feed) {
      return json({ status: "blocked", reason: "CJ does not currently confirm this advertiser is joined and active and that this feed belongs to it.", readOnly: true, databaseWritesPerformed: false, publicationPerformed: false }, 409);
    }

    try {
      const result = await importCjProductFeed({
        token: Deno.env.get("CJ_API_TOKENS"), feedId, advertiserId, targetCountry,
        allowedGoogleCategoryIds: categoryIds, categoryMap,
      });
      return json({
        status: result.complete ? "read_only_feed_test_passed" : "read_only_feed_test_incomplete",
        verifiedCategoryMappingsUsed: categoryIds.length,
        readOnly: true,
        databaseWritesPerformed: false,
        trackingClicksGenerated: false,
        publicationPerformed: false,
        advertiserCountryAllowlist: allowlist,
        result,
      }, result.complete ? 200 : 409);
    } catch (error) {
      return json({ status: "read_only_feed_test_failed", error: String(error?.message ?? error).slice(0, 300), readOnly: true, databaseWritesPerformed: false, trackingClicksGenerated: false, publicationPerformed: false }, 502);
    }
  }

  if (jobType === "cj_product_import_preview") {
    const { data: connectors, error: connectorError } = await db
      .from("autobot_connectors")
      .select("id,network,affiliate_program_id,affiliate_account_id,capabilities")
      .eq("network", "cj")
      .eq("enabled", true)
      .eq("authorization_status", "approved");
    if (connectorError) return json({ error: "Unable to inspect approved CJ connectors." }, 500);
    if (!connectors?.length) {
      return json({
        status: "blocked",
        reason: "No approved and enabled CJ connector is configured.",
        productRecordsRequested: false,
        trackingClicksGenerated: false,
        publicationPerformed: false,
      }, 409);
    }
    if (connectors.length !== 1) {
      return json({ status: "blocked", reason: "Exactly one approved CJ connector is required for a deterministic import preview." }, 409);
    }

    const connector = connectors[0];
    const capabilities = Array.isArray(connector.capabilities) ? connector.capabilities : [];
    const feedEntries = capabilities.map((value) => String(value).match(/^feed:(\d+):(\d+)$/)).filter(Boolean);
    const categoryEntries = capabilities.map((value) => String(value).match(/^google-category:(\d+):([a-z0-9-]+)$/)).filter(Boolean);
    if (feedEntries.length !== 1 || categoryEntries.length === 0) {
      return json({
        status: "blocked",
        reason: "CJ connector must configure one joined feed and approved Google taxonomy mappings. Destination markets are loaded from current verified advertiser terms, not a manually selected country.",
        productRecordsRequested: false,
        trackingClicksGenerated: false,
        publicationPerformed: false,
      }, 409);
    }

    const { data: program, error: programError } = await db
      .from("affiliate_programs").select("id,network,is_active")
      .eq("id", connector.affiliate_program_id).maybeSingle();
    const { data: account, error: accountError } = await db
      .from("affiliate_accounts").select("id,affiliate_program_id,status")
      .eq("id", connector.affiliate_account_id).maybeSingle();
    if (programError || accountError) return json({ error: "Unable to verify the CJ affiliate programme and account." }, 500);
    if (!program?.is_active || !String(program.network).toLowerCase().includes("cj") ||
        account?.status !== "active" || account.affiliate_program_id !== program.id) {
      return json({
        status: "blocked",
        reason: "The CJ affiliate programme and account must both be active and correctly linked.",
        productRecordsRequested: false,
        trackingClicksGenerated: false,
        publicationPerformed: false,
      }, 409);
    }

    const [feedId, advertiserId] = feedEntries[0].slice(1);
    const allowedGoogleCategoryIds = categoryEntries.map((entry) => Number(entry[1]));
    const categoryMap = Object.fromEntries(categoryEntries.map((entry) => [entry[1], entry[2]]));

    // Advertiser programme terms are the sole source of the programme-wide market allowlist.
    const { data: terms, error: termsError } = await db.from("affiliate_program_terms")
      .select("verification_status,source_url,reviewed_at,expires_at,terms_data")
      .eq("affiliate_program_id", program.id)
      .maybeSingle();
    if (termsError) return json({ error: "Unable to verify current CJ advertiser market terms." }, 500);
    const now = Date.now();
    const reviewedAt = Date.parse(terms?.reviewed_at ?? "");
    const expiresAt = terms?.expires_at ? Date.parse(terms.expires_at) : null;
    let termsSource;
    try { termsSource = new URL(terms?.source_url ?? ""); } catch { termsSource = null; }
    const rawCountryCodes = terms?.terms_data?.serviceable_country_codes;
    const countryCodes = Array.isArray(rawCountryCodes)
      ? [...new Set(rawCountryCodes.map((value) => String(value).trim().toUpperCase()).filter((value) => /^[A-Z]{2}$/.test(value)))].sort()
      : [];
    if (terms?.verification_status !== "verified" || termsSource?.protocol !== "https:" ||
        !Number.isFinite(reviewedAt) || reviewedAt > now || now - reviewedAt > 90 * 24 * 60 * 60 * 1000 ||
        (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= now)) || countryCodes.length === 0) {
      return json({
        status: "blocked",
        reason: "Current verified CJ advertiser terms with an explicit serviceable_country_codes allowlist are required. No countries are inferred.",
        productRecordsRequested: false,
        trackingClicksGenerated: false,
        publicationPerformed: false,
      }, 409);
    }
    const { data: activeCountries, error: countriesError } = await db.from("countries")
      .select("code").eq("is_active", true).in("code", countryCodes);
    if (countriesError) return json({ error: "Unable to validate advertiser countries against the active country directory." }, 500);
    const activeCountryCodes = new Set((activeCountries ?? []).map((row) => row.code));
    const verifiedCountryCodes = countryCodes.filter((code) => activeCountryCodes.has(code));
    if (verifiedCountryCodes.length !== countryCodes.length) {
      return json({
        status: "blocked",
        reason: "At least one country in the verified advertiser allowlist is missing from the active country directory. Review required; no market is silently dropped.",
        missingCountryCodes: countryCodes.filter((code) => !activeCountryCodes.has(code)),
        productRecordsRequested: false,
        trackingClicksGenerated: false,
        publicationPerformed: false,
      }, 409);
    }

    let cjSummary;
    try {
      cjSummary = await getCjConnectionSummary({ token: Deno.env.get("CJ_API_TOKENS") });
    } catch (error) {
      return json({ status: "connection_failed", error: String(error?.message ?? error).slice(0, 250) }, 502);
    }
    const joinedAdvertiser = (cjSummary.advertisers ?? []).some((item) => item.advertiserId === advertiserId);
    const approvedFeed = (cjSummary.feeds ?? []).some((item) =>
      item.feedId === feedId && item.advertiserId === advertiserId
    );
    if (!joinedAdvertiser || !approvedFeed) {
      return json({
        status: "blocked",
        reason: "Configured CJ feed is not present under a currently joined and active advertiser.",
        productRecordsRequested: false,
        trackingClicksGenerated: false,
        publicationPerformed: false,
      }, 409);
    }

    const startedAt = new Date().toISOString();
    const { data: run, error: runError } = await db.from("autobot_runs").insert({
      provider_name: "cj",
      job_type: "sourcing",
      status: "running",
      target_count: 50,
      started_at: startedAt,
    }).select("id").single();
    if (runError) return json({ error: "Unable to create CJ import run record." }, 500);

    try {
      const marketImports = [];
      for (const countryCode of verifiedCountryCodes) {
        const imported = await importCjProductFeed({
          token: Deno.env.get("CJ_API_TOKENS"),
          feedId,
          advertiserId,
          targetCountry: countryCode,
          allowedGoogleCategoryIds,
          categoryMap,
          pageSize: 50,
        });
        if (!imported.complete) {
          throw new Error("CJ feed pagination is incomplete for " + countryCode + ": " + imported.incompleteReason);
        }
        marketImports.push({ countryCode, imported });
      }

      const stagingRows = marketImports.flatMap(({ countryCode, imported }) =>
        imported.candidates
          .filter((candidate) => candidate.externalProductId)
          .map((candidate) => ({
            run_id: run.id,
            connector_id: connector.id,
            provider_name: "cj",
            program_id: program.id,
            account_id: account.id,
            external_product_id: candidate.externalProductId,
            idempotency_key: cjCandidateIdempotencyKey(feedId, candidate.externalProductId, countryCode),
            candidate_data: candidate,
            affiliate_data: {
              url: candidate.affiliateUrl,
              status: candidate.affiliateLinkStatus,
              publisherPropertyId: "101953001",
            },
            validation_result: {
              eligible: false,
              status: "held",
              checks: [],
              failures: [
                ...candidate.holdReasons,
                "Independent product rating, review count, seller history and badge evidence are not supplied by CJ Product Feed API.",
                "Verified product-specific delivery, stock, tax and import evidence is required for this country.",
                "Image usage authorisation and independently verified description evidence are still required.",
              ],
            },
            stage_status: "held",
            last_seen_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }))
      );

      let stagedCount = 0;
      if (stagingRows.length) {
        const { data: staged, error: stageError } = await db
          .from("autobot_candidate_staging")
          .upsert(stagingRows, { onConflict: "idempotency_key", ignoreDuplicates: true })
          .select("id");
        if (stageError) throw new Error("Unable to stage CJ candidates: " + stageError.message);
        stagedCount = staged?.length ?? 0;
      }

      const recordsRead = marketImports.reduce((sum, item) => sum + item.imported.count, 0);
      const heldCount = marketImports.reduce((sum, item) => sum + item.imported.heldCount, 0);
      const filteredCount = marketImports.reduce((sum, item) => sum + item.imported.filteredCount, 0);
      const awaitingEvidenceCount = marketImports.reduce((sum, item) => sum + item.imported.awaitingEvidenceCount, 0);
      const completedAt = new Date().toISOString();
      const report = {
        recordsRead,
        recordsCreated: stagedCount,
        recordsUpdated: 0,
        recordsFailed: recordsRead - stagingRows.length,
        eligibleCount: 0,
        shortfall: 50,
        heldCount,
        filteredCount,
        awaitingEvidenceCount,
        advertiserCountryAllowlist: verifiedCountryCodes,
        countryResults: marketImports.map(({ countryCode, imported }) => ({
          countryCode,
          recordsRead: imported.count,
          heldCount: imported.heldCount,
          filteredCount: imported.filteredCount,
          awaitingEvidenceCount: imported.awaitingEvidenceCount,
        })),
        feedId,
        advertiserId,
        termsSourceUrl: terms.source_url,
        termsReviewedAt: terms.reviewed_at,
        trackingClicksGenerated: false,
        publicationPerformed: false,
        reason: "Each advertiser-approved country is queried separately. Product candidates remain held until independent product-specific delivery, quality, image-rights and affiliate-link evidence passes.",
        completedAt,
      };
      const { error: finishError } = await db.from("autobot_runs").update({
        status: recordsRead ? "partial" : "blocked",
        records_read: report.recordsRead,
        records_created: report.recordsCreated,
        records_updated: 0,
        records_failed: report.recordsFailed,
        eligible_count: 0,
        shortfall: 50,
        report,
        finished_at: completedAt,
      }).eq("id", run.id);
      if (finishError) throw new Error("Unable to finish CJ import run record: " + finishError.message);

      return json({
        status: recordsRead ? "staged_for_evidence_review" : "no_products_returned",
        runId: run.id,
        recordsRead,
        recordsStaged: stagedCount,
        heldCount,
        filteredCount,
        awaitingEvidenceCount,
        advertiserCountryAllowlist: verifiedCountryCodes,
        countryResults: report.countryResults,
        eligibleCount: 0,
        shortfall: 50,
        trackingClicksGenerated: false,
        publicationPerformed: false,
      });
    } catch (error) {
      await db.from("autobot_runs").update({
        status: "failed",
        error_summary: String(error?.message ?? error).slice(0, 500),
        finished_at: new Date().toISOString(),
      }).eq("id", run.id);
      return json({ status: "import_failed", error: String(error?.message ?? error).slice(0, 300), publicationPerformed: false }, 502);
    }
  }

  if (jobType === "cj_connection_test") {
    const cjToken = Deno.env.get("CJ_API_TOKENS");
    try {
      const result = await getCjConnectionSummary({ token: cjToken });
      return json({ ...result, message: "CJ read-only connection test completed. No products were imported and no affiliate links were generated." });
    } catch (error) {
      const message = String(error?.message ?? error).slice(0, 300);
      return json({ status: "connection_failed", error: message, readOnly: true, publicationPerformed: false }, 502);
    }
  }

  const { data: schedule, error: scheduleError } = await db
    .from("autobot_schedule_config").select("*").eq("job_type", jobType).maybeSingle();
  if (scheduleError) return json({ error: "Unable to read autobot schedule." }, 500);
  if (!schedule?.enabled) return json({ status: "disabled", jobType, message: "This schedule is deliberately disabled until an authorised provider and scheduler setup are complete." }, 409);

  const { data: connectors, error: connectorError } = await db
    .from("autobot_connectors")
    .select("id,name,network,access_mode,authorization_status,affiliate_program_id,affiliate_account_id,credential_secret_name,capabilities")
    .eq("enabled", true)
    .eq("authorization_status", "approved");
  if (connectorError) return json({ error: "Unable to inspect approved marketplace connectors." }, 500);

  const { data: run, error: insertError } = await db.from("autobot_runs").insert({
    job_type: jobType,
    status: "blocked",
    target_count: schedule.target_count,
    finished_at: new Date().toISOString(),
    report: {
      reason: connectors?.length
        ? "Provider-specific adapter and credential validation are not yet registered."
        : "No approved and enabled marketplace connector is configured.",
      approvedConnectorCount: connectors?.length ?? 0,
      publicationPerformed: false,
    },
    error_summary: "No runnable authorised provider adapter is configured.",
  }).select("id,job_type,status,target_count,created_at").single();
  if (insertError) return json({ error: "Unable to record autobot run." }, 500);

  return json({
    status: "blocked",
    run,
    message: "The run was safely recorded and blocked. No scraping, unapproved API access, or publication was attempted.",
  }, 202);
});
