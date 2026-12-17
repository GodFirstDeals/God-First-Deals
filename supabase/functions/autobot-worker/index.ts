// @ts-nocheck
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.0";
import { getCjConnectionSummary, inspectCjProductSearchSchema, importCjProductFeedPage } from "./cj-client.js";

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
  if (jobType !== "sourcing" && jobType !== "price_refresh" && jobType !== "cj_connection_test" && jobType !== "cj_product_schema_test" && jobType !== "cj_product_import_preview") {
    return json({ error: "jobType must be sourcing, price_refresh, cj_connection_test, or cj_product_schema_test, or cj_product_import_preview." }, 400);
  }


  if (jobType === "cj_product_schema_test") {
    try {
      const result = await inspectCjProductSearchSchema({ token: Deno.env.get("CJ_API_TOKENS") });
      return json(result);
    } catch (error) {
      return json({ status: "schema_inspection_failed", error: String(error?.message ?? error).slice(0, 300), readOnly: true }, 502);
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
    const countryEntries = capabilities.map((value) => String(value).match(/^country:([A-Z]{2})$/)).filter(Boolean);
    const categoryEntries = capabilities.map((value) => String(value).match(/^google-category:(\d+):([a-z0-9-]+)$/)).filter(Boolean);
    if (feedEntries.length !== 1 || countryEntries.length !== 1 || categoryEntries.length === 0) {
      return json({
        status: "blocked",
        reason: "CJ connector must explicitly configure one joined feed, one destination country and approved Google taxonomy mappings.",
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
    const countryCode = countryEntries[0][1];
    const allowedGoogleCategoryIds = categoryEntries.map((entry) => Number(entry[1]));
    const categoryMap = Object.fromEntries(categoryEntries.map((entry) => [entry[1], entry[2]]));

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
      const imported = await importCjProductFeedPage({
        token: Deno.env.get("CJ_API_TOKENS"),
        feedId,
        advertiserId,
        targetCountry: countryCode,
        allowedGoogleCategoryIds,
        categoryMap,
        limit: 50,
      });

      const stagingRows = imported.candidates
        .filter((candidate) => candidate.externalProductId)
        .map((candidate) => ({
          run_id: run.id,
          connector_id: connector.id,
          provider_name: "cj",
          program_id: program.id,
          account_id: account.id,
          external_product_id: candidate.externalProductId,
          idempotency_key: ["cj", feedId, candidate.externalProductId, countryCode].join(":"),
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
              "Verified destination-country delivery, tax and import evidence is still required.",
              "Image usage authorisation and independently verified description evidence are still required.",
            ],
          },
          stage_status: "held",
          last_seen_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }));

      let stagedCount = 0;
      if (stagingRows.length) {
        const { data: staged, error: stageError } = await db
          .from("autobot_candidate_staging")
          .upsert(stagingRows, { onConflict: "idempotency_key", ignoreDuplicates: true })
          .select("id");
        if (stageError) throw new Error("Unable to stage CJ candidates: " + stageError.message);
        stagedCount = staged?.length ?? 0;
      }

      const completedAt = new Date().toISOString();
      const report = {
        recordsRead: imported.count,
        recordsCreated: stagedCount,
        recordsUpdated: 0,
        recordsFailed: imported.count - stagingRows.length,
        eligibleCount: 0,
        shortfall: 50,
        heldCount: imported.heldCount,
        filteredCount: imported.filteredCount,
        awaitingEvidenceCount: imported.awaitingEvidenceCount,
        destinationCountry: countryCode,
        feedId,
        advertiserId,
        trackingClicksGenerated: false,
        publicationPerformed: false,
        reason: "All CJ candidates remain held until independent quality, image-rights, affiliate-link and destination-country evidence passes.",
        completedAt,
      };
      const { error: finishError } = await db.from("autobot_runs").update({
        status: imported.count ? "partial" : "blocked",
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
        status: imported.count ? "staged_for_evidence_review" : "no_products_returned",
        runId: run.id,
        recordsRead: imported.count,
        recordsStaged: stagedCount,
        heldCount: imported.heldCount,
        filteredCount: imported.filteredCount,
        awaitingEvidenceCount: imported.awaitingEvidenceCount,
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
