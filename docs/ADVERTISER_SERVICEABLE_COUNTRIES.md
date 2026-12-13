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

## Structured advertiser programme terms

The live database now has an affiliate_program_terms registry with admin-only row access. It stores the source URL, programme terms name/version, review date, optional expiry, verification status and structured policy/commission data.

Amazfit US terms supplied by the publisher were recorded as verified on 2026-12-13:

- Both listed purchase actions are US-customer actions, have a 30-day referral period, unlimited occurrences, Standard locking after the 10th of the month, and a 4% base commission.
- Item-list overrides are recorded exactly: list 45594 = 0% (non-commissionable); 50869 = 5%; 50868 = 6%; 50871 = 8%; 58175 = 10%.
- Direct linking is recorded as not allowed; email, software and social media are allowed; coupons are restricted to programme-exclusive coupons; negative matching is required for protected SEM keywords.
- The protected keyword list was not provided in full in the captured terms, so keyword-level checks are not implemented. The terms record explicitly flags that missing list.
- The 5%-10% item-list rate must not be assigned to a product unless its CJ item-list membership is independently verified. The programme's 4% base rate is not a guarantee of a product's commission.
- The free-shipping-over-$30 statement is stored as a US-only programme note and must still be checked against each product/order; it is not a delivery promise.

The draft-product validation service now reads current verified programme terms and includes them in its validation result. It also applies the terms' explicit country allowlist. The service-area table remains the primary live advertiser-country gate.

Not yet implemented: automatic CJ terms synchronization; protected-keyword list enforcement; paid-search campaign controls; per-product CJ item-list membership lookup and commission calculation. Until those are connected to authoritative CJ data, do not treat these fields as fully automated compliance checks.
