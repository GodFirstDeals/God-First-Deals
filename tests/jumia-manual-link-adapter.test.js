import test from "node:test";
import assert from "node:assert/strict";
import { prepareJumiaManualAffiliateLink } from "../src/lib/autobot/jumia-manual-link-adapter.js";

const validInput = {
  sku: "GE779EA800HI3NAFAMZ",
  productTitle: "20,000mAh Ultra Slim Power Bank",
  productUrl: "https://www.jumia.com.ng/20000mah-ultra-slim-power-bank-fast-charging-dual-usb-ports-portable-charger-for-mobile-phone-easypie-mpg11965909.html?utm_medium=social&utm_campaign=pdpshare-apps",
  affiliateUrl: "https://jmia.io/yUsJkjy",
};

test("prepares a JForce manual link without claiming verification", () => {
  const result = prepareJumiaManualAffiliateLink(validInput);
  assert.equal(result.accepted, true);
  assert.equal(result.network, "jumia");
  assert.equal(result.countryCode, "NG");
  assert.equal(result.currency, "NGN");
  assert.equal(result.record.sku, "GE779EA800HI3NAFAMZ");
  assert.equal(result.record.affiliateUrl, "https://jmia.io/yUsJkjy");
  assert.equal(result.record.affiliateLinkStatus, "unchecked");
  assert.equal(result.record.productMatchStatus, "unverified");
  assert.equal(result.writesPerformed, false);
  assert.equal(result.publicationEnabled, false);
});

test("accepts the full JForce affiliate host when a product path is present", () => {
  const result = prepareJumiaManualAffiliateLink({
    ...validInput,
    affiliateUrl: "https://jforce.jumia.com.ng/product/abc123",
  });
  assert.equal(result.accepted, true);
});

test("rejects a missing or malformed SKU", () => {
  for (const sku of ["", "123", "SKU WITH SPACES", null]) {
    const result = prepareJumiaManualAffiliateLink({ ...validInput, sku });
    assert.equal(result.accepted, false);
    assert.ok(result.errors?.some((error) => error.startsWith("sku ")));
  }
});

test("rejects non-Jumia product hosts and non-HTTPS product URLs", () => {
  for (const productUrl of [
    "http://www.jumia.com.ng/product/abc",
    "https://example.com/product/abc",
    "https://www.jumia.com.ng.evil.example/product/abc",
    "https://user:pass@www.jumia.com.ng/product/abc",
  ]) {
    assert.equal(prepareJumiaManualAffiliateLink({ ...validInput, productUrl }).accepted, false);
  }
});

test("rejects unapproved affiliate hosts and unsafe URLs", () => {
  for (const affiliateUrl of [
    "http://jmia.io/abc",
    "https://example.com/abc",
    "https://jmia.io.evil.example/abc",
    "https://user:pass@jmia.io/abc",
    "javascript:alert(1)",
  ]) {
    assert.equal(prepareJumiaManualAffiliateLink({ ...validInput, affiliateUrl }).accepted, false);
  }
});

test("rejects root-only affiliate and product URLs", () => {
  assert.equal(prepareJumiaManualAffiliateLink({ ...validInput, affiliateUrl: "https://jmia.io/" }).accepted, false);
  assert.equal(prepareJumiaManualAffiliateLink({ ...validInput, productUrl: "https://www.jumia.com.ng/" }).accepted, false);
});

test("rejects overlong titles and non-object input", () => {
  assert.equal(prepareJumiaManualAffiliateLink(null).accepted, false);
  assert.equal(prepareJumiaManualAffiliateLink({ ...validInput, productTitle: "x".repeat(181) }).accepted, false);
});

test("does not imply a redirect check, database write or publication", () => {
  const result = prepareJumiaManualAffiliateLink(validInput);
  assert.ok(result.record);
  assert.match(result.record.warnings.join(" "), /has not been followed/);
  assert.equal(result.writesPerformed, false);
  assert.equal(result.publicationEnabled, false);
});
