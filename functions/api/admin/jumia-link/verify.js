const ALLOWED_START_HOSTS = new Set(["jmia.io", "jforce.jumia.com.ng"]);
const EXACT_ALLOWED_REDIRECT_HOSTS = new Set(["jmia.io"]);
const JUMIA_NG_ROOT = "jumia.com.ng";
const ADJUST_REDIRECT_ROOT = "adj.st";
const JUMIA_HOST = "www.jumia.com.ng";
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 7000;
const MAX_BODY_BYTES = 2048;

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

function isAllowedRedirectHost(hostname) {
  const host = hostname.toLowerCase();
  return EXACT_ALLOWED_REDIRECT_HOSTS.has(host) ||
    host === JUMIA_NG_ROOT ||
    host.endsWith("." + JUMIA_NG_ROOT) ||
    host === ADJUST_REDIRECT_ROOT ||
    host.endsWith("." + ADJUST_REDIRECT_ROOT);
}

function safeHttpsUrl(value, hosts) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      !hosts.has(url.hostname.toLowerCase()) ||
      url.username ||
      url.password ||
      url.port
    ) return null;
    return url;
  } catch {
    return null;
  }
}

function safeJumiaCandidateUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      !(url.hostname.toLowerCase() === JUMIA_NG_ROOT ||
        url.hostname.toLowerCase().endsWith("." + JUMIA_NG_ROOT)) ||
      url.username ||
      url.password ||
      url.port
    ) return null;
    return url;
  } catch {
    return null;
  }
}

function safeRedirectUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      !isAllowedRedirectHost(url.hostname) ||
      url.username ||
      url.password ||
      url.port
    ) return null;
    return url;
  } catch {
    return null;
  }
}

function productId(url) {
  const match = url.pathname.match(/-((?:(?:mpg|[a-z]{2,5})[a-z0-9]{5,}|[0-9]{6,}))\.html$/i);
  return match ? match[1].toLowerCase() : null;
}

async function verifyAdministrator(request, env) {
  const authorization = request.headers.get("authorization") || "";
  if (!authorization.startsWith("Bearer ") || authorization.length > 4096) return false;
  const token = authorization.slice(7);
  if (!token || token.length > 4000) return false;

  const base = String(env.SUPABASE_URL || "").replace(/\/$/, "");
  const key = env.SUPABASE_PUBLISHABLE_KEY;
  if (!base || !key) throw new Error("Server authentication is not configured.");

  const headers = { apikey: key, authorization: "Bearer " + token };
  const userResponse = await fetch(base + "/auth/v1/user", {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!userResponse.ok) return false;

  const adminResponse = await fetch(base + "/rest/v1/rpc/is_admin", {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!adminResponse.ok) return false;
  return (await adminResponse.json()) === true;
}

function hasJForceTracking(url) {
  return url.searchParams.get("utm_source") === "JFORCE" &&
    url.searchParams.get("utm_medium") === "JF_Affiliate" &&
    url.searchParams.get("utm_campaign") === "JF_Affiliate_NG" &&
    (url.searchParams.get("adj_label") || "").includes("type*jforce");
}

async function resolveJumiaDestination(affiliateUrl) {
  const directJumia = safeHttpsUrl(affiliateUrl, new Set([JUMIA_HOST]));
  if (directJumia) {
    if (!hasJForceTracking(directJumia)) {
      return { ok: false, reason: "A direct Jumia URL must contain the required JForce tracking markers." };
    }
    if (!productId(directJumia)) {
      return { ok: false, reason: "The direct JForce URL does not contain a recognized product identifier." };
    }
    let response;
    try {
      response = await fetch(directJumia.toString(), {
        method: "GET",
        redirect: "manual",
        headers: {
          "user-agent": "GodFirstDeals-LinkVerifier/1.0",
          accept: "text/html,application/xhtml+xml",
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { ok: false, reason: "The JForce destination could not be reached safely." };
    }
    await response.body?.cancel();
    if (response.status !== 200) {
      return { ok: false, reason: "The direct JForce URL did not return a Jumia product page." };
    }
    return { ok: true, destinationUrl: directJumia.toString(), productId: productId(directJumia) };
  }

  let current = safeHttpsUrl(affiliateUrl, ALLOWED_START_HOSTS);
  if (!current || current.pathname === "/") {
    return { ok: false, reason: "Enter a valid HTTPS JForce product link." };
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!isAllowedRedirectHost(current.hostname)) {
      return {
        ok: false,
        reason: `The link redirected to an unapproved host (${current.hostname.toLowerCase()}). No request was sent to that host.`,
      };
    }

    let response;
    try {
      response = await fetch(current.toString(), {
        method: "GET",
        redirect: "manual",
        headers: {
          "user-agent": "GodFirstDeals-LinkVerifier/1.0",
          accept: "text/html,application/xhtml+xml",
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { ok: false, reason: "The affiliate destination could not be reached safely." };
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location || hop === MAX_REDIRECTS) {
        return { ok: false, reason: "The affiliate link has an invalid or excessive redirect chain." };
      }
      let next;
      try {
        next = new URL(location, current);
      } catch {
        return { ok: false, reason: "The affiliate link returned an invalid redirect." };
      }
      const safeNext = safeRedirectUrl(next.toString());
      if (!safeNext) {
        return {
          ok: false,
          reason: `The link redirected to an unapproved host (${next.hostname.toLowerCase()}). No request was sent to that host.`,
        };
      }
      current = safeNext;
      continue;
    }

    await response.body?.cancel();
    if (response.status !== 200 || current.hostname.toLowerCase() !== JUMIA_HOST) {
      return { ok: false, reason: "The affiliate link did not finish at a Jumia Nigeria product page." };
    }
    if (!productId(current)) {
      return { ok: false, reason: "The final Jumia URL does not contain a recognized product identifier." };
    }
    return { ok: true, destinationUrl: current.toString(), productId: productId(current) };
  }

  return { ok: false, reason: "The affiliate link exceeded the redirect limit." };
}

export async function onRequestPost({ request, env }) {
  if (request.method !== "POST") return json(405, { error: "Method not allowed." });
  const origin = request.headers.get("origin");
  let requestOrigin;
  try {
    requestOrigin = new URL(request.url).origin;
  } catch {
    return json(403, { error: "Request origin is not permitted." });
  }
  // Compare against the actual Pages Function request origin. This enforces
  // same-origin requests without depending on a separately configured string
  // that can differ between custom-domain and preview deployments.
  if (!origin || origin !== requestOrigin) {
    return json(403, { error: "Request origin is not permitted." });
  }
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
    return json(415, { error: "Send a JSON request." });
  }

  const length = Number(request.headers.get("content-length") || 0);
  if (length > MAX_BODY_BYTES) return json(413, { error: "Request is too large." });

  try {
    if (!(await verifyAdministrator(request, env))) {
      return json(403, { error: "Administrator verification failed." });
    }

    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return json(413, { error: "Request is too large." });
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return json(400, { error: "Invalid JSON request." });
    }

    const candidate = safeJumiaCandidateUrl(body?.candidateUrl);
    if (!candidate || candidate.pathname === "/") {
      let candidateHost = "invalid URL";
      try {
        candidateHost = new URL(String(body?.candidateUrl || "")).hostname.toLowerCase() || candidateHost;
      } catch { /* Keep the safe generic label for malformed input. */ }
      return json(400, {
        error: `Candidate must be an HTTPS Jumia Nigeria product URL on jumia.com.ng or one of its subdomains (received: ${candidateHost}).`,
      });
    }
    const expectedProductId = productId(candidate);
    if (!expectedProductId) {
      return json(422, { status: "unverified", error: "Candidate URL has no recognized product identifier." });
    }

    const affiliateUrl = body?.affiliateUrl;
    const resolved = await resolveJumiaDestination(affiliateUrl);
    if (!resolved.ok) return json(422, { status: "unverified", error: resolved.reason });

    if (resolved.productId !== expectedProductId) {
      return json(200, {
        status: "rejected",
        matches: false,
        candidateProductId: expectedProductId,
        resolvedProductId: resolved.productId,
        destinationUrl: resolved.destinationUrl,
        reason: "The affiliate link resolves to a different Jumia product.",
      });
    }

    return json(200, {
      status: "matched_pending_tracking_verification",
      matches: true,
      productId: expectedProductId,
      destinationUrl: resolved.destinationUrl,
      trackingStatus: "unverified",
      publicationEnabled: false,
      reason: "Product destination matches. Affiliate tracking and all product evidence remain unverified.",
    });
  } catch (error) {
    return json(500, {
      error: error instanceof Error && error.message === "Server authentication is not configured."
        ? error.message
        : "Link verification could not be completed.",
    });
  }
}
