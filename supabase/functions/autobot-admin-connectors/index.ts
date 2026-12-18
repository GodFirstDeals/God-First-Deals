// @ts-nocheck
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.0";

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
    const [programs, requests, countries] = await Promise.all([
      db.from("affiliate_programs").select("id,name,network,is_active")
        .ilike("network", "cj").eq("is_active", true).order("name"),
      db.from("autobot_connector_requests")
        .select("id,program_id,publisher_cid,advertiser_id,advertiser_name,feed_id,feed_name,destination_country_code,status,verification,created_at")
        .order("created_at", { ascending: false }).limit(50),
      db.from("countries").select("code,name,currency_code")
        .eq("is_active", true).order("name"),
    ]);
    if (programs.error || requests.error || countries.error) return json({ error: "Unable to load CJ connector registration records and active market countries." }, 500);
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
      programs: programs.data ?? [],
      requests: requests.data ?? [],
      countries: countries.data ?? [],
      ...connection,
      credentialConfigured: Boolean(Deno.env.get("CJ_API_TOKENS")?.trim()),
      credentialSecretName: "CJ_API_TOKENS",
      connectorActivationPerformed: false,
    });
  }

  if (body.action !== "request_registration") return json({ error: "Unsupported action." }, 400);
  const programId = String(body.programId ?? "");
  const advertiserId = String(body.advertiserId ?? "").trim();
  const feedId = String(body.feedId ?? "").trim();
  const country = String(body.countryCode ?? "").trim().toUpperCase();
  const publisherCid = "8148926";

  if (!/^[0-9a-f-]{36}$/i.test(programId) || !/^\d+$/.test(advertiserId) ||
      !/^\d+$/.test(feedId) || !/^[A-Z]{2}$/.test(country)) {
    return json({ error: "Choose a CJ programme and enter valid numeric advertiser/feed IDs and a two-letter destination country." }, 400);
  }

  const workerSecret = Deno.env.get("AUTOBOT_CRON_SECRET");
  if (!workerSecret?.trim()) return json({ error: "The private CJ verification service is not configured." }, 503);
  const { data: countryRecord, error: countryError } = await db.from("countries")
    .select("code").eq("code", country).eq("is_active", true).maybeSingle();
  if (countryError) return json({ error: "Unable to verify destination country." }, 500);
  if (!countryRecord) return json({ error: "Destination country is not active in the verified country directory." }, 409);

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

  const { data: request, error: insertError } = await db.from("autobot_connector_requests")
    .insert({
      provider_name: "cj",
      program_id: program.id,
      publisher_cid: publisherCid,
      advertiser_id: advertiserId,
      advertiser_name: advertiser.name,
      feed_id: feedId,
      feed_name: feed.feedName,
      destination_country_code: country,
      status: "pending_review",
      verification: {
        publisherCidVerifiedByConnection: summary.companyId === publisherCid,
        advertiserJoinedAndActive: true,
        feedBelongsToAdvertiser: true,
        feedCurrency: feed.currency,
        feedProductCount: feed.productCount,
        feedLastUpdated: feed.lastUpdated,
        destinationCountrySelected: country,
        verifiedAt: new Date().toISOString(),
        credentialSecretName: "CJ_API_TOKENS",
      },
    })
    .select("id,advertiser_name,feed_name,destination_country_code,status,created_at")
    .single();

  if (insertError) {
    if (insertError.code === "23505") return json({ error: "A registration request for this advertiser, feed and country already exists." }, 409);
    return json({ error: "Could not save the connector registration request." }, 500);
  }

  return json({
    status: "pending_review",
    request,
    message: "CJ advertiser and feed were verified. The connector request is saved for review; no affiliate account was activated, no connector was enabled, and no products were imported or published.",
    connectorActivationPerformed: false,
    productImportPerformed: false,
    publicationPerformed: false,
  }, 201);
});
