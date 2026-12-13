# Advertiser serviceable-country restrictions

God First Deals stores offers against individual destination countries and requires fresh, verified country-level stock, delivery, tax and import evidence before publication or storefront display.

This adds a second, advertiser-level restriction layer:

- `affiliate_program_service_areas` stores countries in which an affiliate programme says it can serve customers.
- A country is allowed only when its status is `verified`, its source URL is present, and its verification timestamp is current.
- Once any service-area record exists for a programme, only countries with a current verified row are allowed. Offers outside that allowlist are deactivated; future attempts to create or activate unsupported offers are rejected. Unreviewed, rejected or expired entries fail closed.
- Existing product records are retained. Deactivated offers are not deleted.
- If no advertiser-level records exist, existing product-country evidence checks still apply. Missing programme data is unknown, not proof of worldwide availability.

## Operational status

The migration `advertiser_serviceable_country_rules` has been applied to the live Supabase project. The matching SQL is committed in `supabase/migrations/20261213000000_advertiser_serviceable_country_rules.sql`.

The live database contains a CJ advertiser record for Amazfit US and a verified United States service-area row based on the CJ advertiser profile supplied by the publisher. Canada and other countries have not been added.

The admin dry-run validation service now reads advertiser service-area rows and excludes offers where the selected country is not in the current verified allowlist.

## Remaining integration limitation

CJ programme terms are not automatically synchronized. An administrator must enter and verify the service-area evidence for each advertiser. The other three CJ advertiser programmes have not yet been entered because their serviceable areas and terms have not been reviewed. Recheck terms when they change.

Do not infer worldwide coverage from missing restrictions or from conversion statistics.
