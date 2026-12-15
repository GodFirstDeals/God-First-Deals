# Autobot worker foundation

## Current state
- Worker scheduling intent is stored in \`public.autobot_schedule_config\`.
- Sourcing target: 50 eligible products per 12-hour cycle.
- Price refresh interval: every 6 hours.
- Both schedules are created **disabled**.
- \`public.autobot_connectors\` accepts only approved API/feed connectors with an affiliate programme, account and secret reference before enablement.
- \`public.autobot_runs\` stores durable job reports.
- \`autobot-worker\` is a secret-authenticated preflight endpoint. It refuses to run while schedules are disabled or no approved connectors are configured. It does not publish products.

## Required configuration before live operation
1. Obtain each marketplace's explicit API/feed approval.
2. Configure credentials as Supabase Edge Function secrets. Never store credentials in database rows or frontend variables.
3. Implement and test the marketplace-specific provider adapter against its official API/feed documentation and rate limits.
4. Add an external scheduler or enable Supabase Cron + pg_net after storing the endpoint and scheduler secret safely in Vault.
5. Keep publication disabled until source, seller, image rights, description, price, affiliate link, programme terms and country-delivery evidence are complete and server-side tests pass.

## Manual preflight
The function accepts POST JSON \`{"jobType":"sourcing"}\` or \`{"jobType":"price_refresh"}\` and requires the \`x-autobot-secret\` header. Configure \`AUTOBOT_CRON_SECRET\` in Edge Function secrets first. Calls without it fail closed.

Do not enable either schedule while no provider is authorised. A run that lacks a usable connector must be recorded as blocked, not counted as successful.


## Scheduler secret setup (owner action)
The Edge Function is deployed with its own shared-secret check. Before GitHub Actions can call it:
1. Generate a long random secret locally (at least 32 random bytes). Do not paste it into chat or commit it.
2. In Supabase Dashboard, open Project Settings / Edge Functions / Secrets (or the Edge Function secrets panel) and add \`AUTOBOT_CRON_SECRET\` with that value.
3. In GitHub, open this repository's Settings / Secrets and variables / Actions / New repository secret. Create \`AUTOBOT_CRON_SECRET\` with the exact same value.
4. The schedule workflow runs from the repository's **default branch** after this feature branch is reviewed and merged. It checks the 6-hour price-refresh schedule and the 12-hour sourcing boundary.
5. Keep database schedule rows disabled until at least one approved connector has an implemented provider adapter, tested credentials and source evidence. Do not enable schedules just to see green workflow runs.

The service-role key is read only inside the Edge Function runtime and must never be added to GitHub secrets, frontend variables, or source files.

## Independent publication guard (added 2026-12-15)
A database `BEFORE UPDATE` trigger now independently blocks a product status transition to `published` unless at least one active country offer passes the additional freshness checks. It is separate from the admin publication RPC and cannot be bypassed by an earlier application-level eligibility result.

The guard requires:
- Current advertiser programme terms and destination service-area evidence (reviewed/verified within 90 days).
- Current seller/product source evidence (observed within 30 days), rating at least 4.0, 50+ reviews, seller rating at least 85%, and at least six months of seller history.
- A recognised Jumia or AliExpress seller badge; other networks must explicitly document whether badge checking is available.
- A currently active affiliate account and HTTPS affiliate tracking link validated within 24 hours with a successful HTTP status.
- Jumia product identity match evidence within 30 days.
- Country stock/delivery/tax/import evidence within 24 hours.
- Current verified price within six hours.
- At least one current authorised/relevant image and a destination-locale description whose evidence matches its content (both within 90 days).

These maximum-age windows are additional fail-closed safeguards. They do not override shorter source expiry timestamps. The existing country catalogue RPC continues to select offers for the visitor's selected country. Automatic publication and scheduled sourcing remain disabled until real approved provider connections and end-to-end tests exist.


## Private staging lifecycle (added 2026-12-15)
The staging table now supports \`draft\`, \`held\`, \`rejected\`, \`processing\`, \`published\`, and \`failed\` states. It records the linked product, processing lease, attempt count, completion timestamp, and failure reason.

- \`claim_autobot_staging_batch(limit)\` is executable only by the Supabase \`service_role\`. It atomically claims eligible drafts using row locks with \`SKIP LOCKED\`; a worker cannot claim the same row concurrently.
- Claims are limited to 1–25 candidates. Expired 20-minute leases return to the queue and candidates are failed after three attempts.
- \`complete_autobot_staging_candidate\` only marks a candidate published when its linked product is already published and has matching verified source identity evidence for the staged affiliate programme and external product ID.
- Authenticated and anonymous clients cannot execute either function.
- Repeated marketplace feeds cannot reset a candidate already processing, published, failed, or rejected. Idempotency keys are scoped by provider, affiliate programme, affiliate account, and external product ID.

This is the secure queue and outcome layer, not yet a complete staging-to-catalogue importer. The next implementation must map provider payloads into the product/offer/evidence tables and invoke the existing publication checks inside a transaction. Do not enable auto-publication or schedules until that end-to-end path is implemented and tested against a real approved source.


## Atomic staging-to-catalogue import (added 2026-12-15)
The private worker now has a service-role-only database RPC, \`import_autobot_staged_candidate(staging_id, payload)\`, which performs the following in one transaction:

1. Locks the staged candidate and confirms it is in the worker's \`processing\` state and passed the application eligibility result.
2. Confirms the connector is enabled, approved, uses an authorised API/feed mode, and matches the staged provider, affiliate programme and account.
3. Confirms the affiliate programme/account are active and the destination country is active, covered by current verified programme terms, and covered by current verified advertiser service-area evidence.
4. Checks the product and seller thresholds, seller badge requirements, affiliate link validation, country stock/delivery/tax/import evidence, destination-locale description evidence, image authorisation/attribution, and current plus historical price evidence.
5. Creates the product, translation, country offer, seller evidence, country evidence, price history, images and image/description evidence.
6. Changes the product to published only after all records exist. The independent database publication trigger runs as part of that update. Any failure rolls back the catalogue writes and leaves the staged candidate held with a reason.
7. Marks the staging record published only after the database trigger accepts the product.

The RPC is executable by \`service_role\` only; \`anon\` and \`authenticated\` cannot execute it. A repeated call for an already-published staging row returns its existing product ID. Duplicate marketplace identities are held rather than creating duplicate products.

The current importer intentionally supports one new product and one destination-country offer per staging record. If that marketplace product already exists, the candidate is held; a separate, verified country-offer extension path is required before adding additional countries to an existing product.

The database function and the store's RPC wrapper are implemented, but the deployed Edge Function does not yet build the verified evidence payload or call this RPC. It remains a prepared import path, not an active publication pipeline. Automatic publication and both schedules remain disabled until the evidence-pack builder, worker orchestration, real approved marketplace connector, and full live end-to-end tests are complete.


## Evidence-pack builder and staged import orchestration (added 2026-12-15)
- \`src/lib/autobot/catalogue-payload.js\` converts a candidate plus independently supplied evidence into the exact database importer payload. It rejects unverified or mismatched seller metrics, unsupported seller badges, stale affiliate-link checks, unverified destination delivery/tax/import information, unlicensed or irrelevant images, missing locale-specific descriptions, and price histories that do not match the newest current offer.
- The builder computes the description MD5 used by the database evidence comparison. Historical price evidence may have expired after its observation, but it must have been valid at observation; the current price must still be fresh and unexpired.
- \`src/lib/autobot/catalogue-import-cycle.js\` claims staged candidates, asks an injected evidence-pack builder for independently verified evidence, resolves the active destination-country currency/locale, and calls the atomic importer.
- The orchestration has an explicit \`publicationEnabled\` switch that defaults to \`false\`. With the default, it does not claim candidates or publish anything. If evidence building fails after a candidate is claimed, the worker records a held reason rather than publishing.
- The store now provides service-role RPC access for candidate claiming and importing, safe hold updates, and active-country lookup.

The evidence-pack builder is an interface, not a marketplace verifier. A provider-specific evidence service still has to obtain and verify the source data through approved marketplace access and other reliable sources. The deployed Edge Function does not yet call this orchestration. Do not enable it until the provider evidence service and end-to-end tests are in place.
