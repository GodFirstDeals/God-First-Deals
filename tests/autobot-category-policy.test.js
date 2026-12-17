import { test } from "node:test";
import assert from "node:assert/strict";
import { AUTOBOT_PRODUCT_CATEGORIES, isAutobotCategoryAllowed, resolveAutobotCategory } from "../src/lib/autobot/category-policy.js";

test("exposes a broad, centrally managed ordinary consumer catalogue", () => {
  assert.ok(AUTOBOT_PRODUCT_CATEGORIES.length >= 30);
  for (const category of ["fashion", "shoes", "furniture", "home-appliances", "consumer-electronics", "books-and-media", "pet-supplies", "musical-instruments", "automotive-accessories", "packaged-food-and-pantry"]) {
    assert.ok(AUTOBOT_PRODUCT_CATEGORIES.includes(category), category);
  }
});

test("normalises known marketplace category labels to canonical categories", () => {
  assert.equal(resolveAutobotCategory("Consumer Electronics"), "consumer-electronics");
  assert.equal(resolveAutobotCategory("Home & Living"), "home-and-living");
  assert.equal(resolveAutobotCategory("Clothing"), "fashion");
  assert.equal(isAutobotCategoryAllowed("Office Supplies"), true);
});

test("holds missing, ambiguous and unknown categories instead of guessing", () => {
  assert.equal(resolveAutobotCategory(""), null);
  assert.equal(resolveAutobotCategory("miscellaneous"), null);
  assert.equal(resolveAutobotCategory("unknown department"), null);
  assert.equal(isAutobotCategoryAllowed("unmapped category"), false);
});
