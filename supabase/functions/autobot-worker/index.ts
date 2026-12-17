// @ts-nocheck
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.0";
import { getCjConnectionSummary, inspectCjProductSearchSchema } from "./cj-client.js";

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
  if (jobType !== "sourcing" && jobType !== "price_refresh" && jobType !== "cj_connection_test" && jobType !== "cj_product_schema_test") {
    return json({ error: "jobType must be sourcing, price_refresh, cj_connection_test, or cj_product_schema_test." }, 400);
  }


  if (jobType === "cj_product_schema_test") {
    try {
      const result = await inspectCjProductSearchSchema({ token: Deno.env.get("CJ_API_TOKENS") });
      return json(result);
    } catch (error) {
      return json({ status: "schema_inspection_failed", error: String(error?.message ?? error).slice(0, 300), readOnly: true }, 502);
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
