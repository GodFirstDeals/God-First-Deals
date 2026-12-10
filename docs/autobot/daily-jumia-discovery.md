# Daily Jumia discovery and manual affiliate-link matching

The desired cadence is one discovery run per day. Discovery must use an authorised
Jumia product feed/export or another source that explicitly permits automated
access. The existing canonical feed parser is ready to normalize a supplied
partner feed, but no actual JForce feed/API specification or export has been
provided. Until an authorised source is configured, the daily job must report
"source not configured"; it must not scrape Jumia pages or fabricate candidates.

For each eligible candidate, the admin queue will show SKU, product URL, price,
description evidence and image evidence, and mark it "Awaiting JForce link".
The administrator generates one JForce link and pastes it against that candidate.

A short link is never considered matched from its hostname alone. A trusted,
protected server-side redirect verifier must first resolve it. The pure
`compareJumiaProductDestination` helper then compares the stable Jumia product
identifier in the candidate URL and resolved destination. Different product
IDs are rejected. Missing/unrecognised IDs remain unverified. A matching
destination is still pending separate affiliate tracking verification.

This helper performs no network calls, database writes, credential handling or
publication. The resolver must be implemented separately with SSRF protections,
HTTPS-only redirects, exact host allowlists, bounded redirect count/time/bytes,
and rejection of private, loopback, link-local and non-public IP destinations.

Images and descriptions remain compulsory. Each product needs a relevant image
with verified usage authorization and attribution, plus an accurate description
supported by reliable evidence. Seller, rating, reviews, current and historical
prices, country availability, delivery, taxes and import restrictions must also
pass the existing gates. Missing evidence means held/draft; the 50-per-12-hour
target never overrides quality.
