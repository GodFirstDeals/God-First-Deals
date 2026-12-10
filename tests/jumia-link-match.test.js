import test from "node:test";
import assert from "node:assert/strict";
import { assessJumiaManualLink, compareJumiaProductDestination } from "../src/lib/autobot/jumia-link-match.js";

const candidate = "https://www.jumia.com.ng/20000mah-power-bank-mpg11965909.html?utm_source=share";

test("same product ID matches even when title and tracking query differ", () => {
  const result = compareJumiaProductDestination(candidate, "https://www.jumia.com.ng/another-title-mpg11965909.html");
  assert.equal(result.status, "matched");
  assert.equal(result.matches, true);
  assert.equal(result.productId, "mpg11965909");
});

test("different product ID is rejected", () => {
  const result = assessJumiaManualLink({
    candidateUrl: candidate,
    affiliateUrl: "https://jmia.io/yUsJkjy",
    resolvedDestinationUrl: "https://www.jumia.com.ng/other-product-mpg99999999.html",
  });
  assert.equal(result.accepted, false);
  assert.equal(result.status, "rejected");
  assert.match(result.reason ?? "", /different Jumia product/);
});

test("a link without a resolved destination stays awaiting verification", () => {
  const result = assessJumiaManualLink({ candidateUrl: candidate, affiliateUrl: "https://jmia.io/yUsJkjy", resolvedDestinationUrl: null });
  assert.equal(result.accepted, true);
  assert.equal(result.status, "awaiting_destination_verification");
  assert.equal(result.matches, false);
});

test("unrecognised product IDs fail closed", () => {
  const result = compareJumiaProductDestination(
    "https://www.jumia.com.ng/product-without-id.html",
    "https://www.jumia.com.ng/other-product-without-id.html",
  );
  assert.equal(result.status, "unverified");
  assert.equal(result.matches, false);
});

test("rejects affiliate URLs outside the exact approved JForce hosts", () => {
  for (const affiliateUrl of [
    "http://jmia.io/a",
    "https://jmia.io.evil.example/a",
    "https://example.com/a",
    "https://user:pass@jmia.io/a",
    "https://jforce.jumia.com.ng/",
  ]) {
    const result = assessJumiaManualLink({ candidateUrl: candidate, affiliateUrl });
    assert.equal(result.accepted, false);
    assert.equal(result.status, "rejected");
  }
});

test("rejects destination URLs outside HTTPS Jumia Nigeria", () => {
  const result = compareJumiaProductDestination(candidate, "https://example.com/mpg11965909.html");
  assert.equal(result.status, "rejected");
  assert.equal(result.matches, false);
});
