# Protected JForce destination verifier

Cloudflare Pages serves the handler at
`POST /api/admin/jumia-link/verify` from
`functions/api/admin/jumia-link/verify.js`.

## Runtime configuration

Set these same two variables in the Cloudflare Pages project's **Production**
and **Preview** environment settings. They are used by both the Pages Function
and the Astro build that creates the administrator sign-in bundle:

- `SUPABASE_URL`: the project's HTTPS Supabase URL.
- `SUPABASE_PUBLISHABLE_KEY`: the project's publishable key (legacy anon key
  is also supported by Supabase).

Do not create separate `PUBLIC_SUPABASE_URL` or
`PUBLIC_SUPABASE_PUBLISHABLE_KEY` variables. The Astro configuration injects
only these two explicitly allowlisted values into the browser bundle. No other
`SUPABASE_*` variables, especially service-role or secret keys, are exposed.

The endpoint never accepts a service-role key. It validates the caller's
Supabase access token with Auth, then calls the existing `is_admin` RPC using
that same user's token. Missing configuration fails closed. Do not put secrets
in browser code or commit them to Git.

## Request

The caller must be signed in as a registered administrator and send a
same-origin JSON POST with a bearer access token. The handler compares the
browser Origin header with the origin of the incoming Pages Function request;
it does not rely on a separately configured SITE_ORIGIN string:

```json
{
  "candidateUrl": "https://www.jumia.com.ng/example-mpg11965909.html",
  "affiliateUrl": "https://jmia.io/example"
}
```

## Redirect restrictions

- HTTPS only; exact initial hosts: `jmia.io` and `jforce.jumia.com.ng`.
- Redirects may remain on the exact `jmia.io` host or move within the
  `jumia.com.ng` domain (the apex and its subdomains). This covers Jumia's
  canonical www/non-www and mobile-host redirects without trusting lookalike
  domains such as `jumia.com.ng.attacker.example`.
- Every redirect is requested manually; automatic redirect following is off.
- The final response must still be HTTP 200 from the exact host
  `www.jumia.com.ng`. Other Jumia subdomains are intermediate hops only.
- Maximum five redirects; each network operation has a seven-second timeout.
- No caller-supplied destination host is fetched. The Adjust hop is only an
  intermediate tracking redirect; it does not qualify as a product destination.
- Adjust reference: https://help.adjust.com/en/article/deep-link-faqs When a redirect is rejected,
  the error reports only the hostname and confirms that no request was sent
  to it; query strings and paths are not exposed.
- The handler does not download or parse product-page HTML.
- Candidate and resolved URL must contain the same recognized Jumia product ID.

This is deliberately fail-closed. Redirects to other Jumia country domains,
third-party tracking domains, or other hosts are not accepted; the allowlist
must be reviewed before any expansion. Cloudflare's outbound fetch runtime
controls DNS resolution; this handler does not claim DNS pinning or independent
IP-level validation. It avoids arbitrary URL fetching by accepting only fixed
provider hosts and rejecting every redirect outside that allowlist.

## What a successful result means

A successful result is only
`matched_pending_tracking_verification`. It confirms the final URL's
recognized product identifier matches the candidate. It does **not** prove that
JForce owns the short link, that commission attribution is working, or that
the product's price, seller, stock, description, image rights, delivery, tax,
or country eligibility is verified. It never writes to Supabase and never
publishes a product.

The endpoint's GET request to the short link may register a click with the
affiliate provider. The endpoint is not a tracking/commission test. Tracking
must remain unverified until a provider-approved verification method is
available.

## Administrator dashboard workflow

The `/admin/autobot` page includes a Jumia / JForce manual intake panel. It
lists Nigerian Jumia offers attached to draft products, including paused offers. For each row,
the administrator supplies the Jumia SKU, the original product URL and the
JForce-generated affiliate URL.

On a successful product-ID match, the dashboard calls the audited
`record_jumia_manual_link_intake` database function. In one transaction it:
- saves the original product URL and SKU on the draft product;
- saves the submitted JForce URL and resolved destination on the offer;
- keeps `link_validation_status` as `unchecked`;
- records the product match as matched, without claiming tracking verification;
- leaves the offer's existing active/paused state unchanged;
- writes an append-only intake history row.

A mismatched destination is recorded as rejected and does not replace the
offer's current affiliate URL. An inactive or paused offer can have its link
matched and saved, but it remains inactive and cannot be published until the
affiliate account and offer are separately confirmed active. Unresolvable links remain unsaved and unverified.
The history table is admin-readable only; direct client writes are revoked.
The database function rechecks the URL host patterns and product identifiers
before recording a match.

Existing drafts without a saved original product URL or SKU require the
administrator to supply those values. The dashboard does not invent them or
fetch Jumia product pages to fill missing details.

## Operational controls still required

Configure Cloudflare rate limiting for this route before broad use. Monitor
failed requests. Keep the redirect allowlist narrow. Do not expose this route
as an unauthenticated public link checker. The admin dashboard is wired to the endpoint and audited database function.
Daily discovery remains separate and cannot run until an authorised Jumia data
source is configured.
