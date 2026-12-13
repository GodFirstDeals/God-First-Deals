# Advertiser serviceable-country restrictions

God First Deals already stores offers against an individual destination country and requires fresh, verified country-level stock, delivery, tax and import evidence before publication or storefront display.

This migration adds a second, advertiser-level restriction layer:

- `affiliate_program_service_areas` stores verified countries in which an affiliate programme says it can serve customers.
- A country is accepted only when its status is `verified`, its source URL is present, and its verification timestamp is current.
- Once any service-area record exists for a programme, only countries with a current verified row are allowed. Offers outside that verified allowlist are deactivated; future attempts to create or activate unsupported offers are rejected. An unreviewed, rejected or expired entry therefore fails closed.
- Existing product records are retained. Deactivated offers are not deleted.
- When no advertiser-level service-area records have been entered yet, the existing product-country evidence checks still apply. This is explicitly an unknown state, not proof of worldwide availability. This is explicitly an unknown state, not proof of worldwide availability.

## Important integration limitation

The database can enforce service-area restrictions, but this migration does not itself retrieve CJ programme terms. A CJ/API/feed integration or administrator evidence entry must first record the advertiser's verified country allowlist. Do not infer worldwide coverage from missing restrictions.

For the Amazfit US programme, record the United States only after its CJ terms have been checked and the source evidence URL has been saved. Do not add Canada or other countries based only on historical conversion percentages.

## Migration

Apply `20261213000000_advertiser_serviceable_country_rules.sql` to the Supabase project before relying on this layer. Then add verified programme-country rows through an authenticated administrator workflow. Until those rows exist, the advertiser-level layer remains unknown.
