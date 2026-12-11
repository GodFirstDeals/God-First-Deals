import test from "node:test";
import assert from "node:assert/strict";
import { onRequestPost } from "../functions/api/admin/jumia-link/verify.js";

const env = {
  SITE_ORIGIN: "https://godfirstdeals.com",
  SUPABASE_URL: "https://project.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "public-test-key",
};

function request(body, overrides = {}) {
  return new Request("https://godfirstdeals.com/api/admin/jumia-link/verify", {
    method: "POST",
    headers: {
      origin: env.SITE_ORIGIN,
      authorization: "Bearer test-session-token",
      "content-type": "application/json",
      ...overrides,
    },
    body: JSON.stringify(body),
  });
}

function mockAdminAndRedirect(destination, admin = true) {
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/auth/v1/user")) return Response.json({ id: "admin-user" });
    if (url.endsWith("/rest/v1/rpc/is_admin")) return Response.json(admin);
    if (url === "https://jmia.io/yUsJkjy") {
      return new Response(null, { status: 302, headers: { location: destination } });
    }
    if (url.startsWith("https://www.jumia.com.ng/")) {
      return new Response("product page", { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  return calls;
}

test("rejects cross-origin requests before authentication or outbound fetch", async () => {
  const original = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; return Response.json({}); };
  try {
    const response = await onRequestPost({
      request: request({
        candidateUrl: "https://www.jumia.com.ng/product-mpg11965909.html",
        affiliateUrl: "https://jmia.io/yUsJkjy",
      }, { origin: "https://evil.example" }),
      env,
    });
    assert.equal(response.status, 403);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = original;
  }
});

test("accepts the actual same-origin request without requiring SITE_ORIGIN configuration", async () => {
  const original = globalThis.fetch;
  const calls = mockAdminAndRedirect("https://www.jumia.com.ng/power-bank-mpg11965909.html");
  try {
    const sameOriginRequest = new Request("https://godfirstdeals.com/api/admin/jumia-link/verify", {
      method: "POST",
      headers: {
        origin: "https://godfirstdeals.com",
        authorization: "Bearer test-session-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        candidateUrl: "https://www.jumia.com.ng/power-bank-mpg11965909.html",
        affiliateUrl: "https://jmia.io/yUsJkjy",
      }),
    });
    const response = await onRequestPost({
      request: sameOriginRequest,
      env: { SUPABASE_URL: env.SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY },
    });
    assert.equal(response.status, 200);
    assert.equal(calls.length, 4);
  } finally {
    globalThis.fetch = original;
  }
});

test("matches the resolved product but leaves tracking and publication disabled", async () => {
  const original = globalThis.fetch;
  const calls = mockAdminAndRedirect("https://www.jumia.com.ng/power-bank-mpg11965909.html");
  try {
    const response = await onRequestPost({
      request: request({
        candidateUrl: "https://www.jumia.com.ng/another-title-mpg11965909.html",
        affiliateUrl: "https://jmia.io/yUsJkjy",
      }),
      env,
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.status, "matched_pending_tracking_verification");
    assert.equal(body.matches, true);
    assert.equal(body.trackingStatus, "unverified");
    assert.equal(body.publicationEnabled, false);
    assert.equal(calls.length, 4);
  } finally {
    globalThis.fetch = original;
  }
});

test("rejects a link that resolves to another Jumia product", async () => {
  const original = globalThis.fetch;
  mockAdminAndRedirect("https://www.jumia.com.ng/other-product-mpg99999999.html");
  try {
    const response = await onRequestPost({
      request: request({
        candidateUrl: "https://www.jumia.com.ng/power-bank-mpg11965909.html",
        affiliateUrl: "https://jmia.io/yUsJkjy",
      }),
      env,
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.status, "rejected");
    assert.equal(body.matches, false);
  } finally {
    globalThis.fetch = original;
  }
});

test("does not follow redirects to unapproved hosts", async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/auth/v1/user")) return Response.json({ id: "admin-user" });
    if (url.endsWith("/rest/v1/rpc/is_admin")) return Response.json(true);
    return new Response(null, { status: 302, headers: { location: "https://evil.example/collect" } });
  };
  try {
    const response = await onRequestPost({
      request: request({
        candidateUrl: "https://www.jumia.com.ng/power-bank-mpg11965909.html",
        affiliateUrl: "https://jmia.io/yUsJkjy",
      }),
      env,
    });
    assert.equal(response.status, 422);
    assert.equal(calls.some((url) => url.includes("evil.example")), false);
  } finally {
    globalThis.fetch = original;
  }
});


test("allows canonical redirects across Jumia Nigeria's root and subdomains", async () => {
  const original = globalThis.fetch;
  const calls = [];
  const destination = "https://www.jumia.com.ng/power-bank-mpg11965909.html";
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/auth/v1/user")) return Response.json({ id: "admin-user" });
    if (url.endsWith("/rest/v1/rpc/is_admin")) return Response.json(true);
    if (url === "https://jmia.io/yUsJkjy") {
      return new Response(null, { status: 302, headers: { location: "https://jumia.com.ng/power-bank-mpg11965909.html" } });
    }
    if (url === "https://jumia.com.ng/power-bank-mpg11965909.html") {
      return new Response(null, { status: 301, headers: { location: "https://m.jumia.com.ng/power-bank-mpg11965909.html" } });
    }
    if (url === "https://m.jumia.com.ng/power-bank-mpg11965909.html") {
      return new Response(null, { status: 302, headers: { location: destination } });
    }
    if (url === destination) return new Response("product page", { status: 200 });
    return new Response("not found", { status: 404 });
  };
  try {
    const response = await onRequestPost({
      request: request({
        candidateUrl: destination,
        affiliateUrl: "https://jmia.io/yUsJkjy",
      }),
      env,
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.status, "matched_pending_tracking_verification");
    assert.equal(body.productId, "mpg11965909");
    assert.equal(calls.includes(destination), true);
  } finally {
    globalThis.fetch = original;
  }
});

test("rejects deceptive domains that merely contain the Jumia name", async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/auth/v1/user")) return Response.json({ id: "admin-user" });
    if (url.endsWith("/rest/v1/rpc/is_admin")) return Response.json(true);
    return new Response(null, { status: 302, headers: { location: "https://jumia.com.ng.attacker.example/collect" } });
  };
  try {
    const response = await onRequestPost({
      request: request({
        candidateUrl: "https://www.jumia.com.ng/power-bank-mpg11965909.html",
        affiliateUrl: "https://jmia.io/yUsJkjy",
      }),
      env,
    });
    const body = await response.json();
    assert.equal(response.status, 422);
    assert.match(body.error, /jumia.com.ng.attacker.example/);
    assert.equal(calls.some((url) => url.includes("attacker.example")), false);
  } finally {
    globalThis.fetch = original;
  }
});


test("allows an Adjust adj.st subdomain in the JForce redirect chain", async () => {
  const original = globalThis.fetch;
  const calls = [];
  const destination = "https://www.jumia.com.ng/power-bank-mpg11965909.html";
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/auth/v1/user")) return Response.json({ id: "admin-user" });
    if (url.endsWith("/rest/v1/rpc/is_admin")) return Response.json(true);
    if (url === "https://jmia.io/yUsJkjy") {
      return new Response(null, { status: 302, headers: { location: "https://aal4.adj.st/redirect" } });
    }
    if (url === "https://aal4.adj.st/redirect") {
      return new Response(null, { status: 302, headers: { location: destination } });
    }
    if (url === destination) return new Response("product page", { status: 200 });
    return new Response("not found", { status: 404 });
  };
  try {
    const response = await onRequestPost({
      request: request({
        candidateUrl: destination,
        affiliateUrl: "https://jmia.io/yUsJkjy",
      }),
      env,
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.status, "matched_pending_tracking_verification");
    assert.equal(body.productId, "mpg11965909");
    assert.equal(calls.includes("https://aal4.adj.st/redirect"), true);
  } finally {
    globalThis.fetch = original;
  }
});

test("accepts Jumia Nigeria apex and mobile candidate product URLs", async () => {
  const original = globalThis.fetch;
  const destination = "https://www.jumia.com.ng/power-bank-mpg11965909.html";
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/auth/v1/user")) return Response.json({ id: "admin-user" });
    if (url.endsWith("/rest/v1/rpc/is_admin")) return Response.json(true);
    if (url === "https://jmia.io/yUsJkjy") {
      return new Response(null, { status: 302, headers: { location: destination } });
    }
    if (url === destination) return new Response("product page", { status: 200 });
    return new Response("not found", { status: 404 });
  };
  try {
    for (const candidateUrl of [
      "https://jumia.com.ng/power-bank-mpg11965909.html",
      "https://m.jumia.com.ng/power-bank-mpg11965909.html",
    ]) {
      const response = await onRequestPost({
        request: request({ candidateUrl, affiliateUrl: "https://jmia.io/yUsJkjy" }),
        env,
      });
      const body = await response.json();
      assert.equal(response.status, 200);
      assert.equal(body.status, "matched_pending_tracking_verification");
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("still rejects a deceptive Adjust lookalike domain", async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/auth/v1/user")) return Response.json({ id: "admin-user" });
    if (url.endsWith("/rest/v1/rpc/is_admin")) return Response.json(true);
    return new Response(null, { status: 302, headers: { location: "https://adj.st.attacker.example/collect" } });
  };
  try {
    const response = await onRequestPost({
      request: request({
        candidateUrl: "https://www.jumia.com.ng/power-bank-mpg11965909.html",
        affiliateUrl: "https://jmia.io/yUsJkjy",
      }),
      env,
    });
    const body = await response.json();
    assert.equal(response.status, 422);
    assert.match(body.error, /adj\.st\.attacker\.example/);
    assert.equal(calls.some((url) => url.includes("attacker.example")), false);
  } finally {
    globalThis.fetch = original;
  }
});

test("rejects a candidate on a non-Jumia host with a diagnostic hostname", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/auth/v1/user")) return Response.json({ id: "admin-user" });
    if (url.endsWith("/rest/v1/rpc/is_admin")) return Response.json(true);
    throw new Error("No affiliate fetch should occur");
  };
  try {
    const response = await onRequestPost({
      request: request({
        candidateUrl: "https://jumia.com.ng.attacker.example/product-123456.html",
        affiliateUrl: "https://jmia.io/yUsJkjy",
      }),
      env,
    });
    const body = await response.json();
    assert.equal(response.status, 400);
    assert.match(body.error, /jumia\.com\.ng\.attacker\.example/);
  } finally {
    globalThis.fetch = original;
  }
});

test("denies signed-in users who are not administrators", async () => {
  const original = globalThis.fetch;
  const calls = mockAdminAndRedirect("https://www.jumia.com.ng/power-bank-mpg11965909.html", false);
  try {
    const response = await onRequestPost({
      request: request({
        candidateUrl: "https://www.jumia.com.ng/power-bank-mpg11965909.html",
        affiliateUrl: "https://jmia.io/yUsJkjy",
      }),
      env,
    });
    assert.equal(response.status, 403);
    assert.equal(calls.length, 2);
  } finally {
    globalThis.fetch = original;
  }
});

test("recognizes Jumia product URLs with numeric-only product IDs", async () => {
  const original = globalThis.fetch;
  const calls = mockAdminAndRedirect("https://www.jumia.com.ng/yinowo-yinowo-yc19-60000mah-power-bank-22.5w-super-fast-charge-with-four-charging-ports-dual-lines-418864735.html");
  try {
    const response = await onRequestPost({
      request: request({
        candidateUrl: "https://www.jumia.com.ng/yinowo-yinowo-yc19-60000mah-power-bank-22.5w-super-fast-charge-with-four-charging-ports-dual-lines-418864735.html",
        affiliateUrl: "https://jmia.io/yUsJkjy",
      }),
      env,
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.status, "matched_pending_tracking_verification");
    assert.equal(body.productId, "418864735");
    assert.equal(body.publicationEnabled, false);
    assert.equal(calls.length, 4);
  } finally {
    globalThis.fetch = original;
  }
});


test("accepts an expanded JForce Jumia URL with required tracking markers", async () => {
  const original = globalThis.fetch;
  const expanded = "https://www.jumia.com.ng/kettle-419473818.html?utm_source=JFORCE&utm_medium=JF_Affiliate&utm_campaign=JF_Affiliate_NG&adj_label=casid*test^type*jforce";
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/auth/v1/user")) return Response.json({ id: "admin-user" });
    if (url.endsWith("/rest/v1/rpc/is_admin")) return Response.json(true);
    if (url === expanded) return new Response("product page", { status: 200 });
    return new Response("not found", { status: 404 });
  };
  try {
    const response = await onRequestPost({
      request: request({
        candidateUrl: "https://www.jumia.com.ng/kettle-419473818.html",
        affiliateUrl: expanded,
      }),
      env,
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.status, "matched_pending_tracking_verification");
    assert.equal(body.productId, "419473818");
    assert.equal(body.trackingStatus, "unverified");
    assert.equal(body.publicationEnabled, false);
    assert.equal(calls.includes(expanded), true);
  } finally {
    globalThis.fetch = original;
  }
});

test("rejects a direct Jumia URL without JForce tracking markers", async () => {
  const original = globalThis.fetch;
  let productFetched = false;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/auth/v1/user")) return Response.json({ id: "admin-user" });
    if (url.endsWith("/rest/v1/rpc/is_admin")) return Response.json(true);
    productFetched = true;
    return new Response("product page", { status: 200 });
  };
  try {
    const response = await onRequestPost({
      request: request({
        candidateUrl: "https://www.jumia.com.ng/kettle-419473818.html",
        affiliateUrl: "https://www.jumia.com.ng/kettle-419473818.html",
      }),
      env,
    });
    assert.equal(response.status, 422);
    assert.equal(productFetched, false);
  } finally {
    globalThis.fetch = original;
  }
});
