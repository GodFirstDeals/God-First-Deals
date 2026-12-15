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
