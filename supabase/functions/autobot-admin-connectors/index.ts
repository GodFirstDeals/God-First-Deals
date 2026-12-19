// @ts-nocheck
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.0";

const APPROVED_CATEGORY_SLUGS = new Set([
  "fashion",
  "shoes",
  "bags-and-luggage",
  "jewelry-and-watches",
  "fashion-accessories",
  "beauty-and-personal-care",
  "home-and-living",
  "home-decor",
  "furniture",
  "kitchen-and-dining",
  "bedding-and-bath",
  "home-storage-and-organization",
  "home-appliances",
  "lighting",
  "garden-and-outdoor-living",
  "consumer-electronics",
  "computers-and-accessories",
  "phones-and-accessories",
  "audio-and-headphones",
  "cameras-and-photography",
  "office-supplies",
  "stationery-and-school-supplies",
  "books-and-media",
  "toys-and-games",
  "educational-products",
  "baby-and-child-care",
  "sports-and-fitness",
  "outdoor-recreation",
  "musical-instruments",
  "arts-and-crafts",
  "pet-supplies",
  "automotive-accessories",
  "packaged-food-and-pantry"
]);

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://godfirstdeals.com",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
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

  const authorization = req.headers.get("Authorization") ?? "";
  const jwt = authorization.replace(/^Bearer\s+/i, "");
  if (!jwt) return json({ error: "Administrator sign-in is required." }, 401);

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return json({ error: "Admin service configuration is incomplete." }, 503);

  const authClient = createClient(url, anonKey, {
    global: { headers: { Authorization: "Bearer " + jwt } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: userData, error: userError } = await authClient.auth.getUser(jwt);
  if (userError || !userData?.user) return json({ error: "Administrator session is invalid." }, 401);
  const { data: isAdmin, error: adminError } = await authClient.rpc("is_admin");
  if (adminError || isAdmin !== true) return json({ error: "Administrator access is required." }, 403);

  const db = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Expected JSON request body." }, 400); }

  if (body.action === "list") {
    const [programs, requests, countries, programTerms, categories, categoryMappings] = await Promise.all([
      db.from("affiliate_programs").select("id,name,network,is_active")
        .ilike("network", "cj").eq("is_active", true).order("name"),
      db.from("autobot_connector_requests")
        .select("id,program_id,publisher_cid,advertiser_id,advertiser_name,feed_id,feed_name,destination_country_code,status,verification,created_at")
        .order("created_at", { ascending: false }).limit(50),
      db.from("countries").select("code,name,currency_code")
        .eq("is_active", true).order("name"),
      db.from("affiliate_program_terms").select("affiliate_program_id,verification_status,source_url,reviewed_at,expires_at,terms_data"),
      db.from("categories").select("id,slug").eq("is_active", true).in("slug", [...APPROVED_CATEGORY_SLUGS]).order("slug"),
      db.from("affiliate_category_mappings").select("id,network,affiliate_program_id,feed_id,source_category_id,source_category_name,google_product_category_id,site_category_id,mapping_status,evidence_url,verified_at").eq("network", "cj").order("source_category_name"),
    ]);
    if (programs.error || requests.error || countries.error || programTerms.error || categories.error || categoryMappings.error) return json({ error: "Unable to load CJ connector registration records, advertiser terms, markets and category mappings." }, 500);
    const termsByProgram = new Map((programTerms.data ?? []).map((item: any) => [item.affiliate_program_id, item]));
    const programmeOptions = (programs.data ?? []).map((item: any) => {
      const terms: any = termsByProgram.get(item.id);
      return {
        ...item,
        serviceable_country_codes: Array.isArray(terms?.terms_data?.serviceable_country_codes)
          ? terms.terms_data.serviceable_country_codes
          : [],
        market_terms_verified: terms?.verification_status === "verified",
        market_terms_reviewed_at: terms?.reviewed_at ?? null,
        market_terms_source_url: terms?.source_url ?? null,
      };
    });
    let connection: Record<string, unknown> = { advertisers: [], feeds: [], status: "not_checked" };
    const workerSecret = Deno.env.get("AUTOBOT_CRON_SECRET");
    if (workerSecret?.trim() && Deno.env.get("CJ_API_TOKENS")?.trim()) {
      try {
        const response = await fetch(url + "/functions/v1/autobot-worker", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-autobot-secret": workerSecret },
          body: JSON.stringify({ jobType: "cj_connection_test" }),
        });
        const summary = await response.json();
        if (!response.ok || summary?.status === "connection_failed") {
          connection = { advertisers: [], feeds: [], status: "connection_failed", connectionError: String(summary?.error ?? "CJ account check failed.") };
        } else {
          connection = { advertisers: summary.advertisers ?? [], feeds: summary.feeds ?? [], status: summary.status ?? "connected" };
        }
      } catch (error) {
        connection = { advertisers: [], feeds: [], status: "connection_failed", connectionError: String(error?.message ?? error).slice(0, 180) };
      }
    }
    return json({
      programs: programmeOptions,
      requests: requests.data ?? [],
      countries: countries.data ?? [],
      categories: categories.data ?? [],
      categoryMappings: categoryMappings.data ?? [],
      ...connection,
      credentialConfigured: Boolean(Deno.env.get("CJ_API_TOKENS")?.trim()),
      credentialSecretName: "CJ_API_TOKENS",
      connectorActivationPerformed: false,
    });
  }

  if (body.action === "save_category_mapping") {
    const programId = String(body.programId ?? "");
    const feedId = String(body.feedId ?? "");
    const sourceCategoryId = String(body.sourceCategoryId ?? "").trim();
    const sourceCategoryName = String(body.sourceCategoryName ?? "").trim().slice(0, 180);
    const googleCategoryId = Number(body.googleProductCategoryId);
    const siteCategorySlug = String(body.siteCategorySlug ?? "").trim();
    let evidence;
    try { evidence = new URL(String(body.evidenceUrl ?? "")); } catch { evidence = null; }
    const officialTaxonomyUrl = "https://www.google.com/basepages/producttype/taxonomy-with-ids.en-US.txt";
    if (!/^[0-9a-f-]{36}$/i.test(programId) || !/^\d+$/.test(feedId) ||
        !/^\d+$/.test(sourceCategoryId) || !sourceCategoryName ||
        !Number.isSafeInteger(googleCategoryId) || googleCategoryId < 0 ||
        sourceCategoryId !== String(googleCategoryId) || evidence?.toString() !== officialTaxonomyUrl ||
        !APPROVED_CATEGORY_SLUGS.has(siteCategorySlug)) {
      return json({ error: "Use the official Google taxonomy file URL, an exact numeric Google taxonomy ID and name, and an approved active site category." }, 400);
    }
    // Verify the supplied ID/name pair against Google's live official taxonomy file;
    // never trust administrator-entered taxonomy labels without source validation.
    let taxonomyResponse: Response;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      try { taxonomyResponse = await fetch(officialTaxonomyUrl, { signal: controller.signal, headers: { Accept: "text/plain" } }); }
      finally { clearTimeout(timeout); }
    } catch {
      return json({ error: "Google's official taxonomy file could not be reached. No mapping was saved; retry when the source is available." }, 503);
    }
    if (!taxonomyResponse.ok) return json({ error: "Google's official taxonomy source returned an error. No mapping was saved." }, 503);
    const taxonomyText = await taxonomyResponse.text();
    const officialLine = taxonomyText.split(/\r?\n/).find((line) => line.startsWith(String(googleCategoryId) + " - "));
    const officialName = officialLine?.slice(String(googleCategoryId).length + 3).trim();
    if (!officialName || officialName.toLocaleLowerCase() !== sourceCategoryName.toLocaleLowerCase()) {
      return json({ error: "The taxonomy ID and category name do not exactly match Google's official taxonomy file. No mapping was saved.", verified: false }, 409);
    }
    const [{ data: program, error: programError }, { data: category, error: categoryError }] = await Promise.all([
      db.from("affiliate_programs").select("id,network,is_active").eq("id", programId).maybeSingle(),
      db.from("categories").select("id,slug").eq("slug", siteCategorySlug).eq("is_active", true).maybeSingle(),
    ]);
    if (programError || categoryError) return json({ error: "Unable to validate the selected programme or site category." }, 500);
    if (!program || program.network !== "cj" || !program.is_active || !category) {
      return json({ error: "Only an active CJ programme and active God First Deals category can be mapped." }, 409);
    }
    const { data: existing, error: existingError } = await db.from("affiliate_category_mappings")
      .select("id").eq("network", "cj").eq("affiliate_program_id", programId)
      .eq("feed_id", feedId).eq("source_category_id", sourceCategoryId).maybeSingle();
    if (existingError) return json({ error: "Unable to check for an existing category mapping." }, 500);
    const values = {
      network: "cj", affiliate_program_id: programId, feed_id: feedId,
      source_category_id: sourceCategoryId, source_category_name: sourceCategoryName,
      google_product_category_id: googleCategoryId, site_category_id: category.id,
      mapping_status: "verified", evidence_url: evidence.toString(),
      verified_at: new Date().toISOString(), verified_by: userData.user.id,
      updated_at: new Date().toISOString(),
    };
    const saved = existing
      ? await db.from("affiliate_category_mappings").update(values).eq("id", existing.id).select("id,network,affiliate_program_id,feed_id,source_category_id,source_category_name,google_product_category_id,site_category_id,mapping_status,evidence_url,verified_at").single()
      : await db.from("affiliate_category_mappings").insert(values).select("id,network,affiliate_program_id,feed_id,source_category_id,source_category_name,google_product_category_id,site_category_id,mapping_status,evidence_url,verified_at").single();
    if (saved.error) return json({ error: "Could not save the verified category mapping." }, 500);
    return json({ mapping: saved.data, verified: true, message: "Category mapping saved as verified for this CJ feed. It will be used by read-only diagnostics and future imports." });
  }


  if (body.action === "discover_feed_categories") {
    const programId = "d2e782e8-ae47-4b29-8223-7b66b03b83c5";
    const advertiserId = "8060577";
    const feedId = "17377704";
    const targetCountry = String(body.targetCountry ?? "").trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(targetCountry)) return json({ error: "Choose an approved DUOTTS destination country." }, 400);
    const workerSecret = Deno.env.get("AUTOBOT_CRON_SECRET");
    if (!workerSecret?.trim() || !Deno.env.get("CJ_API_TOKENS")?.trim()) {
      return json({ error: "The private CJ category discovery service is not configured.", readOnly: true }, 503);
    }
    try {
      const response = await fetch(url + "/functions/v1/autobot-worker", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-autobot-secret": workerSecret },
        body: JSON.stringify({ jobType: "cj_category_discovery_readonly", programId, advertiserId, feedId, targetCountry }),
      });
      const result = await response.json();
      // Keep the admin function response at HTTP 200 so supabase-js preserves
      // the structured worker payload for the UI. The worker's own HTTP status
      // remains visible as workerHttpStatus and the domain status/reason is
      // displayed instead of the generic "Edge Function returned a non-2xx".
      return json({ ...result, workerHttpStatus: response.status, upstreamOk: response.ok, readOnly: true,
        databaseWritesPerformed: false, trackingClicksGenerated: false,
        connectorActivationPerformed: false, publicationPerformed: false }, 200);
    } catch (error) {
      return json({ error: "Read-only category discovery could not be reached: " + String(error?.message ?? error).slice(0, 180),
        readOnly: true, databaseWritesPerformed: false, connectorActivationPerformed: false, publicationPerformed: false }, 502);
    }
  }

  if (body.action === "run_readonly_feed_test") {
    // This diagnostic is deliberately pinned to the verified DUOTTS advertiser/feed.
    // It cannot activate a connector, create staging rows, generate links or publish.
    const programId = "d2e782e8-ae47-4b29-8223-7b66b03b83c5";
    const advertiserId = "8060577";
    const feedId = "17377704";
    const targetCountry = String(body.targetCountry ?? "").trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(targetCountry)) {
      return json({ error: "Choose a destination country from the verified DUOTTS allowlist." }, 400);
    }
    const { data: program, error: programError } = await db.from("affiliate_programs")
      .select("id,network,is_active").eq("id", programId).maybeSingle();
    if (programError) return json({ error: "Unable to verify the DUOTTS programme." }, 500);
    if (!program || program.network !== "cj" || program.is_active !== true) {
      return json({ error: "The verified DUOTTS CJ programme is not active. Test blocked." }, 409);
    }
    const { data: terms, error: termsError } = await db.from("affiliate_program_terms")
      .select("verification_status,source_url,reviewed_at,expires_at,terms_data")
      .eq("affiliate_program_id", programId).maybeSingle();
    if (termsError) return json({ error: "Unable to verify current DUOTTS terms." }, 500);
    const rawCodes = terms?.terms_data?.serviceable_country_codes;
    const reviewedAt = Date.parse(terms?.reviewed_at ?? "");
    const expiresAt = terms?.expires_at ? Date.parse(terms.expires_at) : null;
    let source;
    try { source = new URL(terms?.source_url ?? ""); } catch { source = null; }
    const validCodes = Array.isArray(rawCodes) && rawCodes.length > 0 &&
      rawCodes.every((code: unknown) => typeof code === "string" && /^[A-Z]{2}$/.test(code)) &&
      new Set(rawCodes).size === rawCodes.length;
    if (terms?.verification_status !== "verified" || source?.protocol !== "https:" ||
        !Number.isFinite(reviewedAt) || reviewedAt > Date.now() || Date.now() - reviewedAt > 90 * 86400000 ||
        (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= Date.now())) ||
        !validCodes || !rawCodes.includes(targetCountry)) {
      return json({ error: "The selected country is not in the current verified DUOTTS allowlist, or the terms need review." }, 409);
    }
    const workerSecret = Deno.env.get("AUTOBOT_CRON_SECRET");
    if (!workerSecret?.trim() || !Deno.env.get("CJ_API_TOKENS")?.trim()) {
      return json({ error: "The private CJ diagnostic service is not configured." }, 503);
    }
    try {
      const response = await fetch(url + "/functions/v1/autobot-worker", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-autobot-secret": workerSecret },
        body: JSON.stringify({
          jobType: "cj_product_feed_readonly_test", programId, advertiserId, feedId,
          targetCountry,
        }),
      });
      const result = await response.json();
      return json({
        ...result,
        workerHttpStatus: response.status,
        readOnly: true,
        databaseWritesPerformed: false,
        trackingClicksGenerated: false,
        connectorActivationPerformed: false,
        publicationPerformed: false,
      }, response.ok ? 200 : response.status);
    } catch (error) {
      return json({ error: "The read-only CJ diagnostic could not be reached: " + String(error?.message ?? error).slice(0, 180),
        readOnly: true, databaseWritesPerformed: false, connectorActivationPerformed: false, publicationPerformed: false }, 502);
    }
  }

  if (body.action === "review_registration") {
    const requestId = String(body.requestId ?? "");
    const decision = String(body.decision ?? "");
    const note = String(body.note ?? "").trim().slice(0, 1000);
    if (!/^[0-9a-f-]{36}$/i.test(requestId) || !["approve", "reject"].includes(decision)) {
      return json({ error: "A valid request and review decision are required." }, 400);
    }
    if (decision === "reject" && !note) return json({ error: "Add a reason before rejecting a request." }, 400);
    const { data: request, error: requestError } = await db.from("autobot_connector_requests")
      .select("id,program_id,advertiser_id,advertiser_name,feed_id,feed_name,status,verification")
      .eq("id", requestId).maybeSingle();
    if (requestError) return json({ error: "Unable to load the connector request." }, 500);
    if (!request || request.status !== "pending_review") return json({ error: "This request is not pending review; refresh the list." }, 409);

    let nextStatus = "rejected";
    if (decision === "approve") {
      const { data: program, error: programError } = await db.from("affiliate_programs")
        .select("id,name,network,is_active").eq("id", request.program_id).maybeSingle();
      if (programError) return json({ error: "Unable to recheck the advertiser programme." }, 500);
      if (!program || String(program.network).toLowerCase() !== "cj" || program.is_active !== true ||
          String(program.name).trim().toLowerCase() !== String(request.advertiser_name).trim().toLowerCase()) {
        return json({ error: "The advertiser programme is no longer active or its exact mapping has changed. Request not approved." }, 409);
      }
      // Recheck the live CJ publisher account, advertiser membership and feed ownership at approval time.
      // A request can remain pending while CJ changes access, advertiser status or feed assignment.
      const workerSecret = Deno.env.get("AUTOBOT_CRON_SECRET");
      if (!workerSecret?.trim() || !Deno.env.get("CJ_API_TOKENS")?.trim()) {
        return json({ error: "Approval blocked: the private CJ verification connection is not configured." }, 503);
      }
      let liveConnection: any;
      try {
        const liveResponse = await fetch(url + "/functions/v1/autobot-worker", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-autobot-secret": workerSecret },
          body: JSON.stringify({ jobType: "cj_connection_test" }),
        });
        liveConnection = await liveResponse.json();
        if (!liveResponse.ok || liveConnection?.status === "connection_failed") {
          return json({ error: "Approval blocked: the live CJ connection check failed." }, 502);
        }
      } catch (error) {
        return json({ error: "Approval blocked: live CJ verification could not be completed: " + String(error?.message ?? error).slice(0, 160) }, 502);
      }
      if (liveConnection?.companyId !== "8148926") {
        return json({ error: "Approval blocked: the connected CJ publisher account does not match the configured publisher CID." }, 409);
      }
      const liveAdvertiser = (liveConnection.advertisers ?? []).find((item: any) =>
        String(item.advertiserId) === String(request.advertiser_id) &&
        String(item.name).trim().toLowerCase() === String(request.advertiser_name).trim().toLowerCase()
      );
      const liveFeed = (liveConnection.feeds ?? []).find((item: any) =>
        String(item.feedId) === String(request.feed_id) &&
        String(item.advertiserId) === String(request.advertiser_id)
      );
      if (!liveAdvertiser || !liveFeed) {
        return json({ error: "Approval blocked: CJ no longer confirms that this advertiser is joined and active and that the selected feed belongs to it." }, 409);
      }
      const { data: terms, error: termsError } = await db.from("affiliate_program_terms")
        .select("verification_status,source_url,reviewed_at,expires_at,terms_data")
        .eq("affiliate_program_id", request.program_id).maybeSingle();
      if (termsError) return json({ error: "Unable to recheck current advertiser terms." }, 500);
      const now = Date.now();
      const reviewedAt = Date.parse(terms?.reviewed_at ?? "");
      const expiresAt = terms?.expires_at ? Date.parse(terms.expires_at) : null;
      let source;
      try { source = new URL(terms?.source_url ?? ""); } catch { source = null; }
      const rawCodes = terms?.terms_data?.serviceable_country_codes;
      const codesValid = Array.isArray(rawCodes) && rawCodes.length > 0 &&
        rawCodes.every((value: unknown) => typeof value === "string" && /^[A-Z]{2}$/.test(value));
      const currentCodes = codesValid ? [...new Set(rawCodes)].sort() : [];
      const submittedCodes = Array.isArray(request.verification?.destinationCountryCodes)
        ? [...new Set(request.verification.destinationCountryCodes)].sort() : [];
      if (terms?.verification_status !== "verified" || source?.protocol !== "https:" ||
          !Number.isFinite(reviewedAt) || reviewedAt > now || now - reviewedAt > 90 * 24 * 60 * 60 * 1000 ||
          (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= now)) ||
          !codesValid || currentCodes.length !== rawCodes.length ||
          JSON.stringify(currentCodes) !== JSON.stringify(submittedCodes) ||
          request.verification?.marketSelectionMode !== "full_verified_advertiser_allowlist") {
        return json({ error: "Approval blocked: current verified advertiser terms no longer exactly match the submitted full country allowlist." }, 409);
      }
      const { data: activeCountries, error: countriesError } = await db.from("countries")
        .select("code").eq("is_active", true).in("code", currentCodes);
      if (countriesError) return json({ error: "Unable to recheck the active country directory." }, 500);
      const activeCodes = new Set((activeCountries ?? []).map((item: any) => item.code));
      const missing = currentCodes.filter((code: string) => !activeCodes.has(code));
      if (missing.length) return json({ error: "Approval blocked: advertiser markets missing from active country directory.", missingCountryCodes: missing }, 409);
      nextStatus = "approved";
    }
    const { data: updated, error: updateError } = await db.from("autobot_connector_requests")
      .update({ status: nextStatus, reviewed_at: new Date().toISOString(), reviewed_by: userData.user.id,
        review_note: note || (decision === "approve" ? "Approved after rechecking the complete verified advertiser allowlist." : null) })
      .eq("id", requestId).eq("status", "pending_review")
      .select("id,advertiser_name,feed_name,status,reviewed_at,reviewed_by,review_note,verification")
      .maybeSingle();
    if (updateError) return json({ error: "Could not save the review decision." }, 500);
    if (!updated) return json({ error: "The request changed while it was being reviewed. Refresh and try again." }, 409);
    return json({ status: nextStatus, request: updated, connectorActivationPerformed: false,
      productImportPerformed: false, publicationPerformed: false,
      message: nextStatus === "approved"
        ? "Connector request approved after current full-allowlist revalidation. Approval does not activate the connector, import products or publish products."
        : "Connector request rejected. No connector was activated and no products were imported or published." });
  }

  if (body.action !== "request_registration") return json({ error: "Unsupported action." }, 400);
  const programId = String(body.programId ?? "");
  const advertiserId = String(body.advertiserId ?? "").trim();
  const feedId = String(body.feedId ?? "").trim();
  const publisherCid = "8148926";

  if (!/^[0-9a-f-]{36}$/i.test(programId) || !/^\d+$/.test(advertiserId) ||
      !/^\d+$/.test(feedId)) {
    return json({ error: "Choose a CJ programme and enter valid numeric advertiser and feed IDs." }, 400);
  }

  const workerSecret = Deno.env.get("AUTOBOT_CRON_SECRET");
  if (!workerSecret?.trim()) return json({ error: "The private CJ verification service is not configured." }, 503);
  const { data: program, error: programError } = await db.from("affiliate_programs")
    .select("id,name,network,is_active").eq("id", programId).maybeSingle();
  if (programError) return json({ error: "Unable to verify selected affiliate programme." }, 500);
  if (!program || String(program.network).toLowerCase() !== "cj" || !program.is_active) {
    return json({ error: "Selected programme is not an active CJ advertiser programme." }, 409);
  }

  let summary;
  try {
    const connectionResponse = await fetch(url + "/functions/v1/autobot-worker", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-autobot-secret": workerSecret,
      },
      body: JSON.stringify({ jobType: "cj_connection_test" }),
    });
    summary = await connectionResponse.json();
    if (!connectionResponse.ok || summary?.status === "connection_failed") {
      throw new Error("The private CJ connection check did not succeed.");
    }
  } catch (error) {
    return json({ error: "CJ account/feed verification failed: " + String(error?.message ?? error).slice(0, 180) }, 502);
  }

  if (summary.companyId !== publisherCid) {
    return json({ error: "The connected CJ publisher account does not match the configured publisher CID.", connectorActivationPerformed: false }, 409);
  }

  const advertiser = (summary.advertisers ?? []).find((item: any) => item.advertiserId === advertiserId);
  const feed = (summary.feeds ?? []).find((item: any) =>
    item.feedId === feedId && item.advertiserId === advertiserId
  );
  if (!advertiser || !feed) {
    return json({
      error: "The advertiser is not currently joined and active, or the feed does not belong to that advertiser.",
      verified: false,
      connectorActivationPerformed: false,
    }, 409);
  }
  if (String(program.name).trim().toLowerCase() !== String(advertiser.name).trim().toLowerCase()) {
    return json({
      error: "The selected database programme name does not exactly match the verified CJ advertiser. Correct the programme mapping before requesting registration.",
      selectedProgram: program.name,
      verifiedAdvertiser: advertiser.name,
      connectorActivationPerformed: false,
    }, 409);
  }

  // Registration is for the advertiser's complete verified country allowlist,
  // never for the administrator's own selected shopper country.
  const { data: terms, error: termsError } = await db.from("affiliate_program_terms")
    .select("verification_status,source_url,reviewed_at,expires_at,terms_data")
    .eq("affiliate_program_id", program.id)
    .maybeSingle();
  if (termsError) return json({ error: "Unable to load the advertiser's verified market terms." }, 500);
  const now = Date.now();
  const reviewedAt = Date.parse(terms?.reviewed_at ?? "");
  const expiresAt = terms?.expires_at ? Date.parse(terms.expires_at) : null;
  let source;
  try { source = new URL(terms?.source_url ?? ""); } catch { source = null; }
  const rawCodes = terms?.terms_data?.serviceable_country_codes;
  const countryCodes = Array.isArray(rawCodes)
    ? [...new Set(rawCodes.map((value: unknown) => String(value).trim().toUpperCase()).filter((value: string) => /^[A-Z]{2}$/.test(value)))].sort()
    : [];
  if (terms?.verification_status !== "verified" || source?.protocol !== "https:" ||
      !Number.isFinite(reviewedAt) || reviewedAt > now || now - reviewedAt > 90 * 24 * 60 * 60 * 1000 ||
      (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= now)) || countryCodes.length === 0) {
    return json({ error: "Current verified advertiser terms with an explicit country allowlist are required. No markets are inferred.", connectorActivationPerformed: false }, 409);
  }
  const { data: activeCountries, error: countriesError } = await db.from("countries")
    .select("code,name,currency_code").eq("is_active", true).in("code", countryCodes);
  if (countriesError) return json({ error: "Unable to validate the advertiser's country allowlist." }, 500);
  const activeByCode = new Map((activeCountries ?? []).map((item: any) => [item.code, item]));
  const missingCodes = countryCodes.filter((code: string) => !activeByCode.has(code));
  if (missingCodes.length) {
    return json({ error: "Some advertiser-approved countries are missing from the active country directory; review is required.", missingCountryCodes: missingCodes, connectorActivationPerformed: false }, 409);
  }
  const countryMarkets = countryCodes.map((code: string) => activeByCode.get(code));
  const primaryCountryCode = countryCodes[0];

  // Make registration submission idempotent. A verified request for the same
  // programme/feed/primary market already represents the full country allowlist.
  // Return that record instead of surfacing a database unique-constraint error.
  const { data: existingRequest, error: existingRequestError } = await db.from("autobot_connector_requests")
    .select("id,advertiser_name,feed_name,destination_country_code,status,verification,created_at")
    .eq("program_id", program.id)
    .eq("feed_id", feedId)
    .eq("destination_country_code", primaryCountryCode)
    .maybeSingle();
  if (existingRequestError) {
    return json({ error: "Unable to check the existing CJ registration request. No new request was created." }, 500);
  }
  if (existingRequest) {
    const existingMarkets = existingRequest.verification?.destinationCountryCodes;
    const sameAllowlist = Array.isArray(existingMarkets) &&
      existingMarkets.length === countryCodes.length &&
      countryCodes.every((code: string) => existingMarkets.includes(code));
    return json({
      status: existingRequest.status,
      request: existingRequest,
      alreadyExists: true,
      allowlistMatchesCurrentTerms: sameAllowlist,
      message: existingRequest.status === "approved"
        ? "This CJ advertiser/feed registration is already approved. Its saved country allowlist is shown below; no duplicate request was created and approval does not activate the connector or publish products."
        : existingRequest.status === "pending_review"
          ? "A registration request for this CJ advertiser/feed is already awaiting review. No duplicate request was created."
          : "A previous registration request already exists with status " + existingRequest.status + ". No duplicate request was created; review its status before taking further action.",
      connectorActivationPerformed: false,
      productImportPerformed: false,
      publicationPerformed: false,
    });
  }

  const { data: request, error: insertError } = await db.from("autobot_connector_requests")
    .insert({
      provider_name: "cj",
      program_id: program.id,
      publisher_cid: publisherCid,
      advertiser_id: advertiserId,
      advertiser_name: advertiser.name,
      feed_id: feedId,
      feed_name: feed.feedName,
      destination_country_code: primaryCountryCode,
      status: "pending_review",
      verification: {
        publisherCidVerifiedByConnection: summary.companyId === publisherCid,
        advertiserJoinedAndActive: true,
        feedBelongsToAdvertiser: true,
        feedCurrency: feed.currency,
        feedProductCount: feed.productCount,
        feedLastUpdated: feed.lastUpdated,
        destinationCountryCodes: countryCodes,
        destinationMarkets: countryMarkets,
        marketSelectionMode: "full_verified_advertiser_allowlist",
        verifiedAt: new Date().toISOString(),
        credentialSecretName: "CJ_API_TOKENS",
      },
    })
    .select("id,advertiser_name,feed_name,destination_country_code,status,verification,created_at")
    .single();

  if (insertError) {
    if (insertError.code === "23505") {
      // Another request may have been created between the pre-check and insert.
      const { data: racedRequest } = await db.from("autobot_connector_requests")
        .select("id,advertiser_name,feed_name,destination_country_code,status,verification,created_at")
        .eq("program_id", program.id)
        .eq("feed_id", feedId)
        .eq("destination_country_code", primaryCountryCode)
        .maybeSingle();
      if (racedRequest) {
        return json({
          status: racedRequest.status,
          request: racedRequest,
          alreadyExists: true,
          message: racedRequest.status === "approved"
            ? "This CJ advertiser/feed registration is already approved. No duplicate request was created."
            : "A registration request for this CJ advertiser/feed already exists. No duplicate request was created.",
          connectorActivationPerformed: false,
          productImportPerformed: false,
          publicationPerformed: false,
        });
      }
    }
    return json({ error: "Could not save the connector registration request." }, 500);
  }

  return json({
    status: "pending_review",
    request,
    message: "CJ advertiser, feed and full verified country allowlist were verified. The connector request is saved for review; no affiliate account was activated, no connector was enabled, and no products were imported or published.",
    connectorActivationPerformed: false,
    productImportPerformed: false,
    publicationPerformed: false,
  }, 201);
});
