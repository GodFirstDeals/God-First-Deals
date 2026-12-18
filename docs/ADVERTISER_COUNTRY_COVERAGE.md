# Advertiser country coverage across affiliate networks

This policy applies to every connected affiliate account and advertiser, regardless of the affiliate network's home country.

## Source of truth
- Use the individual advertiser's current programme terms, approved territories, shipping policy, and provider API fields when those fields explicitly state supported countries.
- Do not infer supported countries from the advertiser's name, programme name, currency, network headquarters, conversion statistics, or countries absent from a list.
- A US-based CJ programme may serve other countries if that advertiser explicitly says so. A global network does not make every seller or product globally available.
- Treat a country list as an exact allowlist. Never add unlisted countries.
- Treat worldwide/global as valid only when the advertiser explicitly documents worldwide coverage and the source is recorded.
- Missing, conflicting, stale, expired or unclear evidence is unknown and must be held for review, not interpreted as worldwide.

## Two independent gates
1. Advertiser/programme permission for the visitor's country.
2. Product-specific delivery, stock, shipping cost and restrictions for that country.

Both must pass. Programme-wide coverage does not prove every item ships to every permitted country.

## Network adapters
Each network adapter translates authoritative provider data and linked advertiser terms into the shared coverage format:
- CJ: joined advertiser terms/approved territories, then product-specific destination evidence.
- AliExpress: seller and product destination support plus applicable affiliate-program restrictions.
- Jumia/JForce: marketplace programme's supported country and specific SKU's local availability.
- Future networks: implement their own source adapter; never reuse another network's assumptions.

The shared record contains exact ISO-3166-1 alpha-2 country codes, explicit-worldwide flag, source URL, verification status, review time and optional expiry. The resolver is fail-closed and requires current verified country service-area evidence.

## Operational limitations
The shared resolver and tests are added as a reusable foundation. Automatic synchronization is possible only where a provider exposes authoritative country/territory data. Otherwise, official advertiser terms must be captured and reviewed. Never fabricate a country list. Do not enable sourcing/publication for an advertiser until its coverage is verified.
