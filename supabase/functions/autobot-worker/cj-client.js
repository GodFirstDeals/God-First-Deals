const CJ_COMPANY_ID = "8148926";
const CJ_PROPERTY_ID = "101953001";
const CJ_GRAPHQL_URL = "https://ads.api.cj.com/query";
const CJ_ADVERTISER_LOOKUP_URL = "https://advertiser-lookup.api.cj.com/v2/advertiser-lookup";

function graphqlErrorSummary(errors, fallback) {
  if (!Array.isArray(errors) || errors.length === 0) return fallback;
  const messages = errors.slice(0, 3).map((item) => {
    const message = String(item?.message ?? "Unknown GraphQL error").replace(/\s+/g, " ").trim();
    const path = Array.isArray(item?.path) ? " [" + item.path.join(".") + "]" : "";
    const code = item?.extensions?.code ? " (" + String(item.extensions.code).slice(0, 60) + ")" : "";
    return (message.slice(0, 220) + code + path).slice(0, 300);
  });
  return fallback + ": " + messages.join(" | ").slice(0, 700);
}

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
    throw new Error(graphqlErrorSummary(parsed.errors, "CJ Product Feed API rejected the feed-summary query"));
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
      throw new Error(graphqlErrorSummary(parsed.errors, "CJ GraphQL schema inspection was rejected by the API"));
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


const CJ_IMPORT_ALLOWED_CATEGORIES = new Set([
  "fashion",
  "shoes",
  "bags-and-luggage",
  "jewelry-and-watches",
  "fashion-accessories",
  "beauty-and-personal-care",
  "home-and-living",
  "home-decor",
  "furniture",
  "kitchen-and-dining",
  "bedding-and-bath",
  "home-storage-and-organization",
  "home-appliances",
  "lighting",
  "garden-and-outdoor-living",
  "consumer-electronics",
  "computers-and-accessories",
  "phones-and-accessories",
  "audio-and-headphones",
  "cameras-and-photography",
  "office-supplies",
  "stationery-and-school-supplies",
  "books-and-media",
  "toys-and-games",
  "educational-products",
  "baby-and-child-care",
  "sports-and-fitness",
  "outdoor-recreation",
  "musical-instruments",
  "arts-and-crafts",
  "pet-supplies",
  "automotive-accessories",
  "packaged-food-and-pantry"
]);

const CJ_BLOCKED_PRODUCT_TERMS = [
  /\bweapon\b/i, /\bfirearm\b/i, /\bguns?\b/i,
  /\bammunition\b/i, /\bknives?\b/i, /\bswitchblade\b/i,
  /\btaser\b/i, /\bpepper spray\b/i, /\bexplosive\b/i,
  /\bintoxicant\b/i, /\brecreational drugs?\b/i,
  /\btobacco\b/i, /\bvape\b/i, /\bcigarette\b/i,
  /\balcoholic beverage\b/i, /\bcasino\b/i, /\bsports betting\b/i, /\brestricted item\b/i,
];

function requiredString(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new Error(label + " is required.");
  return value.trim();
}

function safeHttpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function safeCategoryForProduct(product, categoryMap) {
  const ids = Array.isArray(product.googleProductCategoryIds)
    ? product.googleProductCategoryIds.map((value) => String(value))
    : [];
  const mapped = [...new Set(ids.map((id) => categoryMap[id]).filter((category) =>
    CJ_IMPORT_ALLOWED_CATEGORIES.has(category)
  ))];
  return mapped.length === 1 && ids.length === 1 ? mapped[0] : null;
}

function isSafeOrdinaryConsumerProduct(product) {
  const searchable = [product.title, product.description, product.catalogName].filter(Boolean).join(" ");
  return !CJ_BLOCKED_PRODUCT_TERMS.some((pattern) => pattern.test(searchable));
}

function moneyValue(value) {
  if (value && typeof value === "object") {
    const amount = Number(value.amount);
    const currency = String(value.currency ?? "").toUpperCase();
    return Number.isFinite(amount) && amount > 0 && /^[A-Z]{3}$/.test(currency)
      ? { amount, currency }
      : null;
  }
  return null;
}


/**
 * Read-only category discovery for one joined CJ feed and destination market.
 * Requests a bounded product sample without category filters or linkCode fields.
 * It never creates tracking URLs, writes to the database, or publishes products.
 * @param {{ token?: string, feedId: string, advertiserId: string, targetCountry: string,
 *   limit?: number, fetchImpl?: typeof fetch, timeoutMs?: number }} options
 */
export async function discoverCjFeedCategories({
  token, feedId, advertiserId, targetCountry, limit = 50,
  fetchImpl = fetch, timeoutMs = 20000,
}) {
  if (typeof token !== "string" || !token.trim()) {
    throw new Error("CJ_API_TOKENS is not configured in the Edge Function environment.");
  }
  const selectedFeed = requiredString(String(feedId ?? ""), "Approved CJ feed ID");
  const selectedAdvertiser = requiredString(String(advertiserId ?? ""), "Joined CJ advertiser ID");
  const country = requiredString(String(targetCountry ?? ""), "Target country").toUpperCase();
  if (!/^\d+$/.test(selectedFeed) || !/^\d+$/.test(selectedAdvertiser)) {
    throw new Error("CJ feed and advertiser IDs must be numeric identifiers.");
  }
  if (!/^[A-Z]{2}$/.test(country)) throw new Error("Target country must be an ISO alpha-2 code.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new Error("Category discovery sample limit must be between 1 and 50.");
  }
  const query = 'query { products(companyId: "' + CJ_COMPANY_ID +
    '", adIds: ["' + selectedFeed + '"], targetCountry: "' + country +
    '", limit: ' + limit + ', offset: 0) {' +
    ' totalCount count resultList { id adId advertiserId advertiserName title brand catalogName googleProductCategoryIds targetCountry } } }';
  const body = await cjFetch(CJ_GRAPHQL_URL, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query }),
  }, fetchImpl, timeoutMs);
  let parsed;
  try { parsed = JSON.parse(body); } catch {
    throw new Error("CJ category discovery response was unreadable.");
  }
  if (Array.isArray(parsed.errors) && parsed.errors.length) {
    throw new Error(graphqlErrorSummary(parsed.errors, "CJ rejected the read-only category discovery query"));
  }
  const result = parsed?.data?.products;
  if (!result || !Array.isArray(result.resultList)) {
    throw new Error("CJ category discovery did not return a product sample.");
  }
  const count = Number(result.count ?? result.resultList.length);
  const totalCount = Number(result.totalCount ?? count);
  if (!Number.isInteger(count) || count < 0 || count > limit ||
      !Number.isInteger(totalCount) || totalCount < count || result.resultList.length !== count) {
    throw new Error("CJ category discovery returned inconsistent sample totals.");
  }
  const categories = new Map();
  const samples = result.resultList.map((product) => {
    const ids = Array.isArray(product.googleProductCategoryIds)
      ? [...new Set(product.googleProductCategoryIds.map((value) => String(value)).filter((value) => /^\d+$/.test(value)))]
      : [];
    for (const id of ids) {
      const current = categories.get(id) ?? { sourceCategoryId: id, productCountInSample: 0, sampleProductTitles: [] };
      current.productCountInSample += 1;
      if (current.sampleProductTitles.length < 5 && String(product.title ?? "").trim()) {
        current.sampleProductTitles.push(String(product.title).trim().slice(0, 180));
      }
      categories.set(id, current);
    }
    return {
      productId: String(product.id ?? ""),
      title: String(product.title ?? "").slice(0, 180),
      brand: String(product.brand ?? "").slice(0, 100),
      catalogName: String(product.catalogName ?? "").slice(0, 140),
      googleProductCategoryIds: ids,
      advertiserId: String(product.advertiserId ?? ""),
      feedId: String(product.adId ?? ""),
      targetCountry: String(product.targetCountry ?? ""),
    };
  });
  return {
    status: "category_discovery_completed",
    feedId: selectedFeed,
    advertiserId: selectedAdvertiser,
    targetCountry: country,
    totalFeedProducts: totalCount,
    sampleCount: count,
    sampleLimit: limit,
    categories: [...categories.values()].sort((a, b) => Number(a.sourceCategoryId) - Number(b.sourceCategoryId)),
    samples,
    readOnly: true,
    databaseWritesPerformed: false,
    trackingClicksGenerated: false,
    publicationPerformed: false,
  };
}

/**
 * Retrieves one bounded page from an explicitly selected, joined CJ feed and
 * requests the publisher's product-specific click URL in the same product
 * result. It never follows the click URL, so it cannot create a tracking click.
 *
 * categoryMap must map the feed's Google taxonomy IDs to canonical categories
 * from the importer-safe subset. Other categories are excluded before staging.
 * Product and seller ratings, image rights, delivery, taxes and import terms
 * are not supplied by this API response and remain unverified.
 *
 * @param {{ token?: string, feedId: string, advertiserId: string, targetCountry: string,
 *   allowedGoogleCategoryIds: number[], categoryMap: Record<string,string>,
 *   limit?: number, offset?: number, fetchImpl?: typeof fetch, timeoutMs?: number }} options
 */
export async function importCjProductFeedPage({
  token,
  feedId,
  advertiserId,
  targetCountry,
  allowedGoogleCategoryIds,
  categoryMap,
  limit = 50,
  offset = 0,
  fetchImpl = fetch,
  timeoutMs = 20000,
}) {
  if (typeof token !== "string" || !token.trim()) {
    throw new Error("CJ_API_TOKENS is not configured in the Edge Function environment.");
  }
  const selectedFeed = requiredString(String(feedId ?? ""), "Approved CJ feed ID");
  const selectedAdvertiser = requiredString(String(advertiserId ?? ""), "Joined CJ advertiser ID");
  const country = requiredString(String(targetCountry ?? ""), "Target country").toUpperCase();
  if (!/^\d+$/.test(selectedFeed) || !/^\d+$/.test(selectedAdvertiser)) {
    throw new Error("CJ feed and advertiser IDs must be numeric identifiers.");
  }
  if (!/^[A-Z]{2}$/.test(country)) throw new Error("Target country must be an ISO alpha-2 code.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new Error("CJ import page limit must be between 1 and 50.");
  }
  if (!Number.isInteger(offset) || offset < 0 || offset > 10000) {
    throw new Error("CJ import offset must be between 0 and 10000.");
  }
  if (!Array.isArray(allowedGoogleCategoryIds) || allowedGoogleCategoryIds.length === 0 ||
      allowedGoogleCategoryIds.some((id) => !Number.isSafeInteger(Number(id)) || Number(id) < 0)) {
    throw new Error("At least one approved Google product taxonomy ID is required; unfiltered CJ imports are disabled.");
  }
  if (!categoryMap || typeof categoryMap !== "object" || Array.isArray(categoryMap)) {
    throw new Error("An explicit Google taxonomy ID to approved site-category map is required.");
  }
  for (const id of allowedGoogleCategoryIds) {
    if (!CJ_IMPORT_ALLOWED_CATEGORIES.has(categoryMap[String(id)])) {
      throw new Error("Every selected Google taxonomy ID must map to an approved site category.");
    }
  }

  const categoryIds = [...new Set(allowedGoogleCategoryIds.map(Number))];
  const query = 'query { products(companyId: "' + CJ_COMPANY_ID +
    '", adIds: ["' + selectedFeed + '"], targetCountry: "' + country +
    '", googleProductCategoryIds: [' + categoryIds.join(",") +
    '], limit: ' + limit + ', offset: ' + offset + ') {' +
    ' totalCount count resultList {' +
    ' id adId advertiserId advertiserName title description brand catalogName' +
    ' imageLink additionalImageLink lastUpdated targetCountry serviceableAreas' +
    ' availability isDeleted googleProductCategoryIds price { amount currency }' +
    ' salePrice { amount currency } linkCode(pid: "' + CJ_PROPERTY_ID + '") { clickUrl }' +
    ' } } }';

  const body = await cjFetch(CJ_GRAPHQL_URL, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ query }),
  }, fetchImpl, timeoutMs);

  let parsed;
  try { parsed = JSON.parse(body); } catch {
    throw new Error("CJ product search returned an unreadable response.");
  }
  if (Array.isArray(parsed.errors) && parsed.errors.length) {
    throw new Error(graphqlErrorSummary(parsed.errors, "CJ rejected the product search or product-specific link query"));
  }
  const result = parsed?.data?.products;
  if (!result || !Array.isArray(result.resultList)) {
    throw new Error("CJ product search did not return a product result list.");
  }
  const count = Number(result.count ?? result.resultList.length);
  const totalCount = Number(result.totalCount ?? count);
  if (!Number.isInteger(count) || count < 0 || count > limit ||
      !Number.isInteger(totalCount) || totalCount < count) {
    throw new Error("CJ product search returned inconsistent pagination metadata.");
  }

  const importableProducts = result.resultList.filter((product) =>
    safeCategoryForProduct(product, categoryMap) && isSafeOrdinaryConsumerProduct(product)
  );
  const filteredCount = result.resultList.length - importableProducts.length;
  const candidates = importableProducts.map((product) => {
    const reasons = [];
    const id = String(product.id ?? "");
    const productFeedId = String(product.adId ?? "");
    const productAdvertiserId = String(product.advertiserId ?? "");
    const category = safeCategoryForProduct(product, categoryMap);
    const price = moneyValue(product.price);
    const salePrice = moneyValue(product.salePrice);
    const imageUrl = safeHttpsUrl(product.imageLink);
    const affiliateUrl = safeHttpsUrl(product.linkCode?.clickUrl);
    const countryAreas = Array.isArray(product.serviceableAreas)
      ? product.serviceableAreas.map((value) => String(value).toUpperCase())
      : [];

    if (!/^\d+$/.test(id)) reasons.push("Missing CJ product ID.");
    if (productFeedId !== selectedFeed || productAdvertiserId !== selectedAdvertiser) {
      reasons.push("Product does not match the selected joined advertiser feed.");
    }
    if (!String(product.title ?? "").trim()) reasons.push("Product title is missing.");
    if (!String(product.description ?? "").trim()) reasons.push("Source description is missing.");
    if (!imageUrl) reasons.push("No valid HTTPS primary image is available.");
    if (!price || price.currency !== String(product.price?.currency ?? "").toUpperCase()) {
      reasons.push("Source price or currency is invalid.");
    }
    if (!affiliateUrl) reasons.push("CJ did not return a valid HTTPS product-specific affiliate URL.");
    if (String(product.targetCountry ?? "").toUpperCase() !== country) {
      reasons.push("CJ product target country does not match the requested destination.");
    }
    if (!countryAreas.length) {
      reasons.push("CJ feed does not provide product-specific serviceable areas for this destination.");
    } else if (!countryAreas.includes(country)) {
      reasons.push("CJ serviceable areas do not include the requested destination.");
    }
    if (product.isDeleted === true) reasons.push("CJ product is marked deleted.");

    return {
      externalProductId: id,
      feedId: productFeedId,
      advertiserId: productAdvertiserId,
      advertiserName: String(product.advertiserName ?? ""),
      title: String(product.title ?? ""),
      description: String(product.description ?? ""),
      brand: product.brand ? String(product.brand) : null,
      category,
      price,
      salePrice: salePrice && salePrice.currency === price?.currency ? salePrice : null,
      imageUrl,
      additionalImageUrls: Array.isArray(product.additionalImageLink)
        ? product.additionalImageLink.map(safeHttpsUrl).filter(Boolean)
        : [],
      productUrl: safeHttpsUrl(product.link),
      affiliateUrl,
      targetCountry: country,
      serviceableAreas: countryAreas,
      sourceLastUpdated: product.lastUpdated ?? null,
      sourceAvailability: product.availability ?? null,
      sourceFeedType: "CJ Product Feed API",
      sourceEvidenceStatus: "unverified",
      affiliateLinkStatus: affiliateUrl ? "generated_unverified" : "missing",
      qualityEvidenceStatus: "missing",
      countryEvidenceStatus: "incomplete",
      stageStatus: reasons.length ? "held" : "awaiting_independent_evidence",
      holdReasons: reasons,
      publishable: false,
    };
  });

  return {
    status: "product_page_imported",
    feedId: selectedFeed,
    advertiserId: selectedAdvertiser,
    targetCountry: country,
    count,
    totalCount,
    offset,
    candidates,
    filteredCount,
    heldCount: candidates.filter((item) => item.stageStatus === "held").length,
    awaitingEvidenceCount: candidates.filter((item) => item.stageStatus === "awaiting_independent_evidence").length,
    trackingClicksGenerated: false,
    databaseWritesPerformed: false,
    publicationPerformed: false,
  };
}

/**
 * @typedef {Object} CjFeedOptions
 * @property {string} token
 * @property {string} feedId
 * @property {string} advertiserId
 * @property {string} targetCountry
 * @property {number[]} allowedGoogleCategoryIds
 * @property {{[key: string]: string}} categoryMap
 * @property {number} [pageSize]
 * @property {typeof fetch} [fetchImpl]
 * @property {number} [timeoutMs]
 *
 * Reads every page CJ exposes through offset pagination. CJ's documented
 * offset window ends at 10,000; larger feeds are explicitly reported as
 * incomplete instead of silently importing only the first page.
 * @param {CjFeedOptions} options
 */
export async function importCjProductFeed(options) {
  const {
    token, feedId, advertiserId, targetCountry, allowedGoogleCategoryIds,
    categoryMap, pageSize = 50, fetchImpl = fetch, timeoutMs = 20000,
  } = options;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 50) {
    throw new Error("CJ import page size must be between 1 and 50.");
  }
  const pages = [];
  const seen = new Set();
  let offset = 0;
  let expectedTotal = null;
  let complete = false;

  while (offset <= 10000) {
    const page = await importCjProductFeedPage({
      token, feedId, advertiserId, targetCountry, allowedGoogleCategoryIds,
      categoryMap, limit: pageSize, offset, fetchImpl, timeoutMs,
    });
    if (expectedTotal === null) expectedTotal = page.totalCount;
    if (page.totalCount !== expectedTotal) {
      throw new Error("CJ feed totalCount changed during pagination; import is incomplete.");
    }
    if (page.count !== page.candidates.length + page.filteredCount) {
      throw new Error("CJ page count does not match returned, filtered and candidate records.");
    }
    for (const candidate of page.candidates) {
      const id = candidate.externalProductId;
      if (id && seen.has(id)) throw new Error("CJ returned a duplicate product across pages.");
      if (id) seen.add(id);
    }
    pages.push(page);
    if (offset + page.count >= expectedTotal) {
      complete = true;
      break;
    }
    if (page.count === 0 || page.count < pageSize) {
      throw new Error("CJ returned a short page before totalCount was reached; import is incomplete.");
    }
    offset += page.count;
  }

  const candidates = pages.flatMap((page) => page.candidates);
  const recordsRead = pages.reduce((sum, page) => sum + page.count, 0);
  const filteredCount = pages.reduce((sum, page) => sum + page.filteredCount, 0);
  return {
    status: complete ? "product_feed_imported" : "product_feed_incomplete",
    complete,
    incompleteReason: complete ? null : "CJ offset pagination reached its documented 10,000 offset ceiling; token/full-feed pagination is required for the remaining records.",
    feedId: String(feedId),
    advertiserId: String(advertiserId),
    targetCountry: String(targetCountry).toUpperCase(),
    totalCount: expectedTotal ?? 0,
    count: recordsRead,
    pageCount: pages.length,
    candidates,
    filteredCount,
    heldCount: candidates.filter((item) => item.stageStatus === "held").length,
    awaitingEvidenceCount: candidates.filter((item) => item.stageStatus === "awaiting_independent_evidence").length,
    trackingClicksGenerated: false,
    databaseWritesPerformed: false,
    publicationPerformed: false,
  };
}


export function cjCandidateIdempotencyKey(feedId, productId, countryCode) {
  const feed = requiredString(String(feedId ?? ""), "CJ feed ID");
  const product = requiredString(String(productId ?? ""), "CJ product ID");
  const country = requiredString(String(countryCode ?? ""), "Destination country").toUpperCase();
  if (!/^\d+$/.test(feed) || !/^\d+$/.test(product) || !/^[A-Z]{2}$/.test(country)) {
    throw new Error("CJ staging identity requires numeric feed/product IDs and an ISO alpha-2 country.");
  }
  return ["cj", feed, product, country].join(":");
}
