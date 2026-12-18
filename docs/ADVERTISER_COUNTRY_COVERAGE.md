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

## Mandatory rule for every network and advertiser

This is a platform-wide invariant, not a CJ-only feature. It applies to every existing account, every advertiser connected through an existing account, and every network/account/advertiser added in the future. No adapter, admin screen, importer, product API, scheduled job, manual upload, or publication path may bypass it.

A connector is registered against the advertiser's complete current verified country allowlist—not the administrator's selected shopper country and not a single default market. The administrator's own country selection is only a preview preference; it must never narrow or expand the advertiser's approved markets. Store and expose the full allowlist with its evidence. If an advertiser has no explicit verified list, registration/import remains blocked pending official review.

Each network adapter translates authoritative provider data and linked advertiser terms into the same shared coverage format:
- CJ: joined advertiser terms/approved territories, then product-specific destination evidence.
- AliExpress: seller and product destination support plus applicable affiliate-program restrictions.
- Jumia/JForce: marketplace programme's supported country and specific SKU's local availability.
- Future networks: implement their own source adapter; never reuse another network's assumptions. A new network adapter is not production-ready until it passes the shared conformance tests below.

The shared record contains exact ISO-3166-1 alpha-2 country codes, explicit-worldwide flag, source URL, verification status, review time and optional expiry. The shared resolver is fail-closed and requires current verified advertiser terms plus current product/country service-area evidence.

## Required adapter conformance tests

Every network adapter must demonstrate all of the following before its connector can be activated:
1. A multi-country allowlist is preserved exactly; it is not reduced to the admin's selected country.
2. A country absent from the advertiser's allowlist is rejected, even if the network itself operates there.
3. An explicitly listed country still requires product-specific delivery/stock evidence for that exact product and country.
4. Missing, stale, expired, future-dated, conflicting or unverifiable terms and delivery evidence are held/blocked.
5. Worldwide is accepted only when the advertiser explicitly documents it; product-specific country evidence remains mandatory.
6. Country-specific results are isolated: availability in one country cannot make the product visible in another.
7. Registration and import previews do not publish products or generate tracking clicks as a side effect.

If a provider API does not expose an authoritative country field, the adapter must use current official advertiser terms captured with a source URL and human verification. It must not guess or silently treat absent data as global coverage.

## Operational limitations
The shared resolver and tests are added as a reusable foundation. Automatic synchronization is possible only where a provider exposes authoritative country/territory data. Otherwise, official advertiser terms must be captured and reviewed. Never fabricate a country list. Do not enable sourcing/publication for an advertiser until its coverage is verified.
