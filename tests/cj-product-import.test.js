import test from "node:test";
import assert from "node:assert/strict";
import { importCjProductFeedPage, discoverCjFeedCategories, cjCandidateIdempotencyKey } from "../supabase/functions/autobot-worker/cj-client.js";

const baseProduct = {
  id: "991001",
  adId: "900100",
  advertiserId: "8024378",
  advertiserName: "Joined Advertiser",
  title: "Wireless headphones",
  description: "Over-ear wireless audio product.",
  brand: "Example",
  link: "https://merchant.example/products/991001",
  imageLink: "https://cdn.example/991001.jpg",
  additionalImageLink: ["https://cdn.example/991001-2.jpg"],
  targetCountry: "US",
  serviceableAreas: ["US", "CA"],
  availability: "in_stock",
  googleProductCategoryIds: [123],
  price: { amount: "49.99", currency: "USD" },
  salePrice: { amount: "39.99", currency: "USD" },
  lastUpdated: "2026-12-17T06:00:00.000Z",
  linkCode: { clickUrl: "https://www.anrdoezrs.net/click-991001" },
};

function responseFor(product = baseProduct) {
  return {
    data: {
      products: {
        totalCount: 1,
        count: 1,
        resultList: [product],
      },
    },
  };
}

function options(overrides = {}) {
  let requestCount = 0;
  let requestBody = "";
  const fetchImpl = async (_url, init) => {
    requestCount += 1;
    requestBody = init.body;
    return new Response(JSON.stringify(responseFor()), { status: 200 });
  };
  return {
    token: "test-token",
    feedId: "900100",
    advertiserId: "8024378",
    targetCountry: "US",
    allowedGoogleCategoryIds: [123],
    categoryMap: { "123": "fashion" },
    fetchImpl,
    get requestCount() { return requestCount; },
    get requestBody() { return requestBody; },
    ...overrides,
  };
}

test("requires an explicit approved taxonomy filter before querying CJ", async () => {
  let called = false;
  await assert.rejects(
    importCjProductFeedPage(options({
      allowedGoogleCategoryIds: [],
      fetchImpl: async () => { called = true; return new Response("{}", { status: 200 }); },
    })),
    /taxonomy ID is required/
  );
  assert.equal(called, false);
});

test("requires every selected taxonomy ID to map to a supported site category", async () => {
  let called = false;
  await assert.rejects(
    importCjProductFeedPage(options({
      categoryMap: {},
      fetchImpl: async () => { called = true; return new Response("{}", { status: 200 }); },
    })),
    /map to an approved site category/
  );
  assert.equal(called, false);
});


test("accepts canonical categories across the expanded God First Deals catalogue", async () => {
  const opts = options({ categoryMap: { "123": "consumer-electronics" } });
  const result = await importCjProductFeedPage(opts);
  assert.equal(result.candidates[0].category, "consumer-electronics");
});

test("rejects unknown or unapproved site categories before querying CJ", async () => {
  let called = false;
  await assert.rejects(
    importCjProductFeedPage(options({
      categoryMap: { "123": "unmapped-category" },
      fetchImpl: async () => { called = true; return new Response("{}", { status: 200 }); },
    })),
    /approved site category/
  );
  assert.equal(called, false);
});

test("requests only the selected joined feed, destination country and approved taxonomy IDs", async () => {
  const opts = options();
  const result = await importCjProductFeedPage(opts);
  const query = JSON.parse(opts.requestBody).query;
  assert.match(query, /adIds: \["900100"\]/);
  assert.match(query, /targetCountry: "US"/);
  assert.match(query, /googleProductCategoryIds: \[123\]/);
  assert.match(query, /linkCode\(pid: "101953001"\)/);
  assert.equal(result.count, 1);
  assert.equal(result.candidates[0].category, "fashion");
  assert.equal(result.candidates[0].affiliateUrl, baseProduct.linkCode.clickUrl);
  assert.equal(result.candidates[0].affiliateLinkStatus, "generated_unverified");
  assert.equal(result.candidates[0].stageStatus, "awaiting_independent_evidence");
  assert.equal(result.candidates[0].publishable, false);
  assert.equal(result.trackingClicksGenerated, false);
  assert.equal(result.databaseWritesPerformed, false);
  assert.equal(result.publicationPerformed, false);
});

test("holds products whose advertiser/feed identity or country does not match", async () => {
  const opts = options({
    fetchImpl: async () => new Response(JSON.stringify(responseFor({
      ...baseProduct,
      advertiserId: "9999999",
      targetCountry: "CA",
    })), { status: 200 }),
  });
  const result = await importCjProductFeedPage(opts);
  assert.equal(result.candidates[0].stageStatus, "held");
  assert.ok(result.candidates[0].holdReasons.some((reason) => /selected joined advertiser feed/.test(reason)));
  assert.ok(result.candidates[0].holdReasons.some((reason) => /target country/.test(reason)));
});


test("holds products when CJ does not provide product-specific delivery areas", async () => {
  const opts = options({
    fetchImpl: async () => new Response(JSON.stringify(responseFor({
      ...baseProduct,
      serviceableAreas: [],
    })), { status: 200 }),
  });
  const result = await importCjProductFeedPage(opts);
  assert.equal(result.candidates[0].stageStatus, "held");
  assert.ok(result.candidates[0].holdReasons.some((reason) => /product-specific serviceable areas/.test(reason)));
  assert.equal(result.candidates[0].publishable, false);
});

test("holds unknown or ambiguous categories rather than guessing", async () => {
  const opts = options({
    fetchImpl: async () => new Response(JSON.stringify(responseFor({
      ...baseProduct,
      googleProductCategoryIds: [123, 456],
    })), { status: 200 }),
  });
  const result = await importCjProductFeedPage(opts);
  assert.equal(result.candidates.length, 0);
  assert.equal(result.filteredCount, 1);
});

test("holds products requiring a safety review", async () => {
  const opts = options({
    fetchImpl: async () => new Response(JSON.stringify(responseFor({
      ...baseProduct,
      title: "Restricted item",
      description: "A product requiring safety review.",
    })), { status: 200 }),
  });
  const result = await importCjProductFeedPage(opts);
  assert.equal(result.candidates.length, 0);
  assert.equal(result.filteredCount, 1);
});

test("does not treat a malformed tracking URL as a generated affiliate link", async () => {
  const opts = options({
    fetchImpl: async () => new Response(JSON.stringify(responseFor({
      ...baseProduct,
      linkCode: { clickUrl: "http://not-secure.example/click" },
    })), { status: 200 }),
  });
  const result = await importCjProductFeedPage(opts);
  assert.equal(result.candidates[0].affiliateUrl, null);
  assert.equal(result.candidates[0].affiliateLinkStatus, "missing");
  assert.equal(result.candidates[0].stageStatus, "held");
});

test("rejects oversized pages and unbounded offsets", async () => {
  await assert.rejects(importCjProductFeedPage(options({ limit: 51 })), /between 1 and 50/);
  await assert.rejects(importCjProductFeedPage(options({ offset: 10001 })), /between 0 and 10000/);
});

import { importCjProductFeed } from "../supabase/functions/autobot-worker/cj-client.js";

function pagedOptions(totalCount, overrides = {}) {
  const requestedOffsets = [];
  const fetchImpl = async (_url, init) => {
    const query = JSON.parse(init.body).query;
    const offset = Number(query.match(/offset: (\d+)/)?.[1] ?? 0);
    const limit = Number(query.match(/limit: (\d+)/)?.[1] ?? 50);
    requestedOffsets.push(offset);
    const count = Math.max(0, Math.min(limit, totalCount - offset));
    const products = Array.from({ length: count }, (_, index) => ({
      ...baseProduct,
      id: String(991001 + offset + index),
    }));
    return new Response(JSON.stringify({ data: { products: {
      totalCount, count, resultList: products,
    } } }), { status: 200 });
  };
  return {
    token: "test-token", feedId: "900100", advertiserId: "8024378",
    targetCountry: "US", allowedGoogleCategoryIds: [123],
    categoryMap: { "123": "fashion" }, pageSize: 50, fetchImpl,
    requestedOffsets, ...overrides,
  };
}

test("paginates all CJ pages and returns complete feed totals", async () => {
  const opts = pagedOptions(121);
  const result = await importCjProductFeed(opts);
  assert.deepEqual(opts.requestedOffsets, [0, 50, 100]);
  assert.equal(result.complete, true);
  assert.equal(result.count, 121);
  assert.equal(result.totalCount, 121);
  assert.equal(result.pageCount, 3);
  assert.equal(result.candidates.length, 121);
  assert.equal(result.databaseWritesPerformed, false);
  assert.equal(result.publicationPerformed, false);
});

test("marks feeds above the CJ offset ceiling incomplete instead of silently truncating", async () => {
  const opts = pagedOptions(10051);
  const result = await importCjProductFeed(opts);
  assert.equal(result.complete, false);
  assert.equal(result.status, "product_feed_incomplete");
  assert.equal(result.count, 10050);
  assert.equal(result.totalCount, 10051);
  assert.match(String(result.incompleteReason), /token\/full-feed pagination is required/);
  assert.equal(result.databaseWritesPerformed, false);
});

test("rejects changing totals during pagination", async () => {
  const opts = pagedOptions(75, {
    fetchImpl: async (_url, init) => {
      const query = JSON.parse(init.body).query;
      const offset = Number(query.match(/offset: (\d+)/)?.[1] ?? 0);
      const count = offset === 0 ? 50 : 25;
      const totalCount = offset === 0 ? 75 : 76;
      return new Response(JSON.stringify({ data: { products: {
        totalCount, count, resultList: Array.from({length: count}, (_, i) => ({
          ...baseProduct, id: String(991001 + offset + i),
        })),
      } } }), { status: 200 });
    },
  });
  await assert.rejects(importCjProductFeed(opts), /totalCount changed/);
});

test("rejects duplicate products returned across CJ pages", async () => {
  const opts = pagedOptions(51, {
    fetchImpl: async () => new Response(JSON.stringify({ data: { products: {
      totalCount: 51, count: 50,
      resultList: Array.from({length: 50}, () => ({ ...baseProduct })),
    } } }), { status: 200 }),
  });
  await assert.rejects(importCjProductFeed(opts), /duplicate product across pages/);
});

test("rejects a short page before the declared total is reached", async () => {
  const opts = pagedOptions(80, {
    fetchImpl: async () => new Response(JSON.stringify({ data: { products: {
      totalCount: 80, count: 20,
      resultList: Array.from({length: 20}, (_, i) => ({
        ...baseProduct, id: String(991001 + i),
      })),
    } } }), { status: 200 }),
  });
  await assert.rejects(importCjProductFeed(opts), /short page before totalCount/);
});


test("uses stable retry keys while isolating the same product across destination countries", () => {
  const first = cjCandidateIdempotencyKey("900100", "991001", "de");
  const retry = cjCandidateIdempotencyKey("900100", "991001", "DE");
  const otherCountry = cjCandidateIdempotencyKey("900100", "991001", "FR");
  assert.equal(first, "cj:900100:991001:DE");
  assert.equal(retry, first);
  assert.notEqual(otherCountry, first);
  assert.throws(() => cjCandidateIdempotencyKey("900100", "991001", "DEU"), /ISO alpha-2/);
});

test("keeps all 26 advertiser markets as independent product-country queries", async () => {
  const markets = ["AT","BE","BG","CZ","DE","DK","EE","ES","FI","FR","GB","GR","HR","HU","IE","IT","LT","LU","LV","NL","PL","PT","RO","SE","SI","SK"];
  const requested = [];
  for (const country of markets) {
    const fetchImpl = async (_url, init) => {
      const query = JSON.parse(init.body).query;
      const requestedCountry = query.match(/targetCountry: "([A-Z]{2})"/)?.[1];
      requested.push(requestedCountry);
      const product = { ...baseProduct, targetCountry: requestedCountry, serviceableAreas: [requestedCountry] };
      return new Response(JSON.stringify({ data: { products: {
        totalCount: 1, count: 1, resultList: [product],
      } } }), { status: 200 });
    };
    const result = await importCjProductFeed({
      token:"test-token", feedId:"900100", advertiserId:"8024378",
      targetCountry:country, allowedGoogleCategoryIds:[123],
      categoryMap:{"123":"fashion"}, fetchImpl,
    });
    assert.equal(result.complete, true);
    assert.equal(result.targetCountry, country);
    assert.equal(result.candidates[0].targetCountry, country);
    assert.equal(result.candidates[0].publishable, false);
  }
  assert.deepEqual(requested, markets);
});

test("discovers real feed category IDs and sample product titles without link generation or writes", async () => {
  let requestBody = "";
  const opts = {
    token: "test-token", feedId: "900100", advertiserId: "8024378", targetCountry: "DE",
    fetchImpl: async (_url, init) => {
      requestBody = init.body;
      return new Response(JSON.stringify({ data: { products: {
        totalCount: 84, count: 2, resultList: [
          { id: "1", adId: "900100", advertiserId: "8024378", title: "E-bike model A", googleProductCategoryIds: [123, 456], targetCountry: "DE" },
          { id: "2", adId: "900100", advertiserId: "8024378", title: "E-bike model B", googleProductCategoryIds: [123], targetCountry: "DE" },
        ],
      } } }), { status: 200 });
    },
  };
  const result = await discoverCjFeedCategories(opts);
  const query = JSON.parse(requestBody).query;
  assert.match(query, /adIds: \["900100"\]/);
  assert.match(query, /targetCountry: "DE"/);
  assert.doesNotMatch(query, /googleProductCategoryIds:/);
  assert.doesNotMatch(query, /linkCode/);
  assert.deepEqual(result.categories.map((item) => [item.sourceCategoryId, item.productCountInSample]), [["123", 2], ["456", 1]]);
  assert.equal(result.categories[0].sampleProductTitles[0], "E-bike model A");
  assert.equal(result.totalFeedProducts, 84);
  assert.equal(result.databaseWritesPerformed, false);
  assert.equal(result.trackingClicksGenerated, false);
  assert.equal(result.publicationPerformed, false);
});

test("rejects invalid discovery inputs before contacting CJ", async () => {
  let called = false;
  await assert.rejects(discoverCjFeedCategories({
    token: "test-token", feedId: "bad", advertiserId: "8024378", targetCountry: "DE",
    fetchImpl: async () => { called = true; return new Response("{}", { status: 200 }); },
  }), /numeric identifiers/);
  assert.equal(called, false);
});


test("surfaces CJ GraphQL validation errors without exposing request credentials", async () => {
  const opts = options({
    fetchImpl: async () => new Response(JSON.stringify({
      errors: [{ message: "Unknown argument targetCountry on field products.", extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }],
    }), { status: 200 }),
  });
  await assert.rejects(
    importCjProductFeedPage(opts),
    /Unknown argument targetCountry on field products.*GRAPHQL_VALIDATION_FAILED/
  );
});
