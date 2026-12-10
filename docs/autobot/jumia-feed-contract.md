# Jumia authorised-feed adapter contract

## Purpose

The first God First Deals marketplace adapter accepts an authorised Jumia partner
feed after it has been exported or mapped into the canonical JSON contract below.
It does not scrape Jumia pages, guess a feed endpoint, bypass access controls, or
call undocumented partner APIs.

The adapter currently supports **Nigeria (NG / NGN) only**. Other country mappings
must be added only after their market/currency and local fulfilment evidence are
configured and verified.

## Canonical JSON envelope

```json
{
  "schema_version": 1,
  "network": "jumia",
  "country_code": "NG",
  "generated_at": "2026-12-10T11:55:00.000Z",
  "feed_url": "https://partner.example/authorised-feed.json",
  "records": [
    {
      "external_product_id": "JUM-123",
      "title": "Product title",
      "description": "Description supplied by the authorised feed",
      "category": "Electronics",
      "product_url": "https://www.jumia.com.ng/product/123",
      "affiliate_url": "https://jmia.io/approved-tracking-link",
      "price": 12500,
      "list_price": 15000,
      "currency": "NGN",
      "observed_at": "2026-12-10T11:55:00.000Z",
      "availability": "in_stock",
      "image_urls": ["https://cdn.example/product.jpg"],
      "rating": 4.7,
      "review_count": 250,
      "seller_positive_rating": 96,
      "seller_months_selling": 20,
      "seller_badges": ["Official Store"],
      "badge_check_available": true
    }
  ]
}
```

The example values are illustrative only, not a real Jumia product or feed URL.

## Safety and validation

- Feed envelope and each price observation must be no more than six hours old.
- Feed, product, affiliate and image URLs must use HTTPS.
- The adapter currently accepts NGN for NG only; it never converts or infers currency.
- Duplicate external product IDs, malformed records, invalid prices and list prices
  below the current price are rejected.
- Affiliate URLs remain `unchecked`; URL syntax is not proof that a tracking link
  is approved or functional.
- Price, seller metrics, badges, stock, images and descriptions remain unverified.
- Image authorization, relevance and attribution must be established separately.
- Country-specific delivery, taxes, imports and restrictions must be verified
  separately; a feed's generic availability field is not enough.
- Prepared records are draft-only. The adapter does not write to Supabase, update
  catalogue records, activate the Jumia account, or publish products.

## Next connection requirement

Before enabling a scheduled import, obtain the actual Jumia/JForce authorised
feed format or documented API access and map its real field names to this
canonical contract. Never put affiliate passwords, API secrets, access tokens or
private feed credentials in this repository or browser code. Use a server-side
secret store when a real authenticated connector is implemented.
