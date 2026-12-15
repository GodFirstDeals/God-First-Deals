// @ts-nocheck
import { createClient } from "@supabase/supabase-js";

function required(value, label) {
  if (!value) throw new Error(label + " is required.");
  return value;
}

export function createSupabaseAutobotStore({
  url = process.env.PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL,
  serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY,
  client,
} = {}) {
  const db = client ?? createClient(required(url, "Supabase URL"), required(serviceRoleKey, "Supabase service-role key"), {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  return {
    async beginJob({ provider, jobType, startedAt, targetCount }) {
      const { data, error } = await db.from("autobot_runs").insert({
        provider_name: provider,
        job_type: jobType,
        status: "running",
        started_at: startedAt,
        target_count: targetCount,
      }).select("id").single();
      if (error) throw new Error("Could not create autobot run: " + error.message);
      return { id: data.id };
    },

    async stageDraft({
      runId, connectorId, candidate, affiliate, validation, provider, programId, accountId, idempotencyKey,
    }) {
      const { data: existing, error: lookupError } = await db.from("autobot_candidate_staging")
        .select("id,stage_status").eq("idempotency_key", idempotencyKey).maybeSingle();
      if (lookupError) throw new Error("Could not check candidate idempotency: " + lookupError.message);

      const now = new Date().toISOString();
      const row = {
        run_id: runId,
        connector_id: connectorId ?? null,
        provider_name: provider,
        program_id: programId,
        account_id: accountId,
        external_product_id: candidate.externalProductId,
        idempotency_key: idempotencyKey,
        candidate_data: candidate,
        affiliate_data: affiliate,
        validation_result: validation,
        stage_status: validation?.eligible === true ? "draft" : "held",
        last_seen_at: now,
        updated_at: now,
      };

      if (existing) {
        // Never let a repeated feed overwrite a candidate already claimed,
        // completed, failed, or explicitly rejected.
        if (!["draft", "held"].includes(existing.stage_status)) {
          const { error } = await db.from("autobot_candidate_staging")
            .update({ last_seen_at: now, updated_at: now })
            .eq("id", existing.id);
          if (error) throw new Error("Could not update candidate last-seen time: " + error.message);
          return { skipped: true, reason: "Candidate is already " + existing.stage_status };
        }

        const { data, error } = await db.from("autobot_candidate_staging")
          .update(row)
          .eq("id", existing.id)
          .in("stage_status", ["draft", "held"])
          .select("id")
          .maybeSingle();
        if (error) throw new Error("Could not update staged marketplace candidate: " + error.message);
        return data ? { updated: true } : { skipped: true, reason: "Candidate state changed during update" };
      }

      const { error } = await db.from("autobot_candidate_staging").insert(row);
      if (error) throw new Error("Could not stage marketplace candidate: " + error.message);
      return { created: true };
    },

    async finishJob(runId, report) {
      const status = report.failed ? "failed"
        : report.eligibleCount > 0 && report.shortfall > 0 ? "partial"
        : report.eligibleCount > 0 ? "succeeded"
        : report.publicationPerformed === false ? "blocked"
        : "partial";
      const { error } = await db.from("autobot_runs").update({
        status,
        records_read: report.recordsRead ?? 0,
        records_created: report.recordsCreated ?? 0,
        records_updated: report.recordsUpdated ?? 0,
        records_failed: report.recordsFailed ?? 0,
        eligible_count: report.eligibleCount ?? 0,
        shortfall: report.shortfall ?? 0,
        report,
        error_summary: report.error ?? null,
        finished_at: report.completedAt ?? new Date().toISOString(),
      }).eq("id", runId);
      if (error) throw new Error("Could not finish autobot run: " + error.message);
    },

    async importStagedCandidate({ stagingId, payload }) {
      if (typeof stagingId !== "string" || !stagingId.trim()) {
        throw new Error("A staging candidate ID is required.");
      }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("A structured catalogue payload is required.");
      }
      const { data, error } = await db.rpc("import_autobot_staged_candidate", {
        p_staging_id: stagingId,
        p_payload: payload,
      });
      if (error) throw new Error("Atomic catalogue import failed: " + error.message);
      return data;
    },

    async appendPriceObservation({ offerId, price, currency, observedAt, evidenceUrl, verificationStatus }) {
      const { error } = await db.from("price_history").insert({
        product_offer_id: offerId,
        price,
        currency_code: currency,
        observed_at: observedAt,
        verification_status: verificationStatus,
        evidence_url: evidenceUrl,
        verified_at: verificationStatus === "verified" ? observedAt : null,
        expires_at: verificationStatus === "verified"
          ? new Date(Date.parse(observedAt) + 6 * 60 * 60 * 1000).toISOString()
          : null,
      });
      if (error) throw new Error("Could not append immutable price observation: " + error.message);
    },
  };
}
