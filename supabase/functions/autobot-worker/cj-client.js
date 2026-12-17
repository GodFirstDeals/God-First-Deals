const CJ_COMPANY_ID = "8148926";
const CJ_PROPERTY_ID = "101953001";
const CJ_GRAPHQL_URL = "https://ads.api.cj.com/query";
const CJ_ADVERTISER_LOOKUP_URL = "https://advertiser-lookup.api.cj.com/v2/advertiser-lookup";

function xmlText(block, tag) {
  const match = block.match(new RegExp("<" + tag + ">([\\s\\S]*?)</" + tag + ">"));
  if (!match) return "";
  return match[1]
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .trim();
}

async function cjFetch(url, init, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    const body = await response.text();
    if (!response.ok) throw new Error("CJ API returned HTTP " + response.status + ".");
    return body;
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("CJ API request timed out.");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read-only account check. Lists joined advertisers first, then requests feed
 * summaries only for those joined advertiser CIDs. It does not fetch products,
 * create affiliate links, write to Supabase, or publish anything.
 */
/** @param {{ token?: string, fetchImpl?: typeof fetch, timeoutMs?: number }} options */
export async function getCjConnectionSummary({
  token,
  fetchImpl = fetch,
  timeoutMs = 15000,
} = {}) {
  if (typeof token !== "string" || !token.trim()) {
    throw new Error("CJ_API_TOKENS is not configured in the Edge Function environment.");
  }

  const lookupUrl = new URL(CJ_ADVERTISER_LOOKUP_URL);
  lookupUrl.searchParams.set("requestor-cid", CJ_COMPANY_ID);
  lookupUrl.searchParams.set("advertiser-ids", "joined");

  const lookupXml = await cjFetch(lookupUrl.toString(), {
    method: "GET",
    headers: { Authorization: "Bearer " + token, Accept: "application/xml" },
  }, fetchImpl, timeoutMs);

  const advertiserPage = lookupXml.match(/<advertisers\b([^>]*)>/i);
  if (!advertiserPage) throw new Error("CJ Advertiser Lookup API returned an unexpected response.");
  const matched = Number(advertiserPage[1].match(/total-matched="(\d+)"/i)?.[1] ?? 0);
  const returned = Number(advertiserPage[1].match(/records-returned="(\d+)"/i)?.[1] ?? 0);
  if (matched > returned) {
    throw new Error("CJ advertiser lookup returned only a partial page; complete pagination is required.");
  }

  const advertiserBlocks = [...lookupXml.matchAll(/<advertiser>([\s\S]*?)<\/advertiser>/g)];
  const advertisers = advertiserBlocks.map((match) => ({
    advertiserId: xmlText(match[1], "advertiser-id"),
    name: xmlText(match[1], "advertiser-name"),
    relationshipStatus: xmlText(match[1], "relationship-status").toLowerCase(),
    accountStatus: xmlText(match[1], "account-status"),
    programUrl: xmlText(match[1], "program-url"),
  })).filter((item) =>
    /^\d+$/.test(item.advertiserId) &&
    item.relationshipStatus === "joined" &&
    item.accountStatus.toLowerCase() === "active"
  );

  if (advertisers.length === 0) {
    return {
      status: "connected_no_active_joined_advertisers",
      companyId: CJ_COMPANY_ID,
      propertyId: CJ_PROPERTY_ID,
      joinedAdvertiserCount: 0,
      feedCount: 0,
      advertisers: [],
      feeds: [],
      readOnly: true,
      publicationPerformed: false,
    };
  }

  const partnerIds = advertisers.map((item) => '"' + item.advertiserId + '"').join(", ");
  const query = '{ productFeeds(companyId: "' + CJ_COMPANY_ID + '", partnerIds: [' + partnerIds + ']) { totalCount count resultList { adId feedName advertiserId productCount advertiserCountry lastUpdated advertiserName language currency sourceFeedType } } }';

  const graphqlBody = await cjFetch(CJ_GRAPHQL_URL, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ query }),
  }, fetchImpl, timeoutMs);

  let parsed;
  try { parsed = JSON.parse(graphqlBody); } catch {
    throw new Error("CJ Product Feed API returned an unreadable response.");
  }
  if (Array.isArray(parsed.errors) && parsed.errors.length) {
    throw new Error("CJ Product Feed API rejected the feed-summary query.");
  }
  const feedResult = parsed?.data?.productFeeds;
  if (!feedResult || !Array.isArray(feedResult.resultList)) {
    throw new Error("CJ Product Feed API response did not contain feed summaries.");
  }

  if (Number(feedResult.totalCount ?? feedResult.count) > Number(feedResult.count ?? 0)) {
    throw new Error("CJ returned a partial feed-summary page; pagination is required before continuing.");
  }
  const joinedIds = new Set(advertisers.map((item) => item.advertiserId));
  const feeds = feedResult.resultList
    .filter((feed) => joinedIds.has(String(feed.advertiserId)))
    .map((feed) => ({
      feedId: String(feed.adId ?? ""),
      feedName: String(feed.feedName ?? ""),
      advertiserId: String(feed.advertiserId ?? ""),
      advertiserName: String(feed.advertiserName ?? ""),
      productCount: Number(feed.productCount ?? 0),
      advertiserCountry: String(feed.advertiserCountry ?? ""),
      lastUpdated: feed.lastUpdated ?? null,
      language: String(feed.language ?? ""),
      currency: String(feed.currency ?? ""),
      sourceFeedType: String(feed.sourceFeedType ?? ""),
    }));

  return {
    status: "connected",
    companyId: CJ_COMPANY_ID,
    propertyId: CJ_PROPERTY_ID,
    joinedAdvertiserCount: advertisers.length,
    feedCount: feeds.length,
    advertisers,
    feeds,
    readOnly: true,
    publicationPerformed: false,
  };
}


function unwrapGraphqlType(type) {
  let current = type;
  while (current && !current.name && current.ofType) current = current.ofType;
  return current?.name ?? null;
}

/**
 * Read-only GraphQL schema inspection. It returns only schema field names and
 * argument names; it never requests product records or creates tracking clicks.
 * @param {{ token?: string, fetchImpl?: typeof fetch, timeoutMs?: number }} options
 */
export async function inspectCjProductSearchSchema({ token, fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  if (typeof token !== "string" || !token.trim()) {
    throw new Error("CJ_API_TOKENS is not configured in the Edge Function environment.");
  }
  const typeRef = "kind name ofType { kind name ofType { kind name ofType { kind name } } }";
  const rootQuery = "query { __schema { queryType { name fields { name args { name type { " + typeRef + " } } type { " + typeRef + " } } } } }";
  const post = async (query) => {
    const body = await cjFetch(CJ_GRAPHQL_URL, {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query }),
    }, fetchImpl, timeoutMs);
    let parsed;
    try { parsed = JSON.parse(body); } catch { throw new Error("CJ GraphQL schema response was unreadable."); }
    if (Array.isArray(parsed.errors) && parsed.errors.length) {
      throw new Error("CJ GraphQL schema inspection was rejected by the API.");
    }
    return parsed.data;
  };
  const root = await post(rootQuery);
  const queryType = root?.__schema?.queryType;
  if (!queryType?.name || !Array.isArray(queryType.fields)) {
    throw new Error("CJ GraphQL schema did not expose its query type.");
  }
  const productField = queryType.fields.find((field) => field.name === "products");
  if (!productField) throw new Error("CJ Product Search API does not expose the documented products query.");
  const resultTypeName = unwrapGraphqlType(productField.type);
  const resultType = resultTypeName ? await post('query { __type(name: "' + resultTypeName + '") { name fields { name type { ' + typeRef + ' } } } }') : null;
  const resultList = resultType?.__type?.fields?.find((field) => field.name === "resultList");
  const productTypeName = resultList ? unwrapGraphqlType(resultList.type) : null;
  const productType = productTypeName ? await post('query { __type(name: "' + productTypeName + '") { name fields { name type { ' + typeRef + ' } } } }') : null;
  const linkField = productType?.__type?.fields?.find((field) => field.name === "linkCode");
  const linkTypeName = linkField ? unwrapGraphqlType(linkField.type) : null;
  const linkType = linkTypeName ? await post('query { __type(name: "' + linkTypeName + '") { name fields { name type { ' + typeRef + ' } } } }') : null;
  return {
    status: "schema_inspected",
    endpoint: CJ_GRAPHQL_URL,
    queryType: queryType.name,
    productsArguments: productField.args.map((arg) => ({ name: arg.name, type: unwrapGraphqlType(arg.type) })),
    resultType: resultTypeName,
    resultFields: (resultType?.__type?.fields ?? []).map((field) => field.name),
    productType: productTypeName,
    productFields: (productType?.__type?.fields ?? []).map((field) => field.name),
    linkCodeArguments: linkField?.args?.map((arg) => ({ name: arg.name, type: unwrapGraphqlType(arg.type) })) ?? [],
    linkCodeType: linkTypeName,
    linkCodeFields: (linkType?.__type?.fields ?? []).map((field) => field.name),
    readOnly: true,
    productRecordsRequested: false,
    trackingClicksGenerated: false,
    publicationPerformed: false,
  };
}
