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
