import { md5 } from "./md5.js";
import { validateProduct } from "./validation.js";

function groupBy(items, key) {
  return items.reduce((groups, item) => {
    const value = item[key];
    if (!groups[value]) groups[value] = [];
    groups[value].push(item);
    return groups;
  }, Object.create(null));
}

async function fetchRows(table, query) {
  const { data, error } = await query;
  if (error) throw new Error(`Could not read ${table}: ${error.message}`);
  return data ?? [];
}

function latestBy(items, keyOf) {
  const result = new Map();
  const sorted = [...items].sort(
    (a, b) => Date.parse(b.observed_at || "") - Date.parse(a.observed_at || "")
  );
  for (const item of sorted) {
    const key = keyOf(item);
    if (!result.has(key)) result.set(key, item);
  }
  return result;
}

function freshVerified(row, now = Date.now()) {
  if (!row || row.verification_status !== "verified") return false;
  const verifiedAt = Date.parse(row.verified_at || "");
  const expiresAt = row.expires_at ? Date.parse(row.expires_at) : null;
  return Number.isFinite(verifiedAt) &&
    verifiedAt <= now &&
    (expiresAt === null || (Number.isFinite(expiresAt) && expiresAt > now));
}

function validHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function descriptionHash(value) {
  return md5(value);
}

/**
 * Read and validate draft products for one country.
 * This function is read-only: it never publishes or modifies records.
 * Requires an authenticated administrator Supabase client.
 */
export async function validateDraftProductsForCountry(targetCountry, client) {
  if (typeof targetCountry !== "string" || !/^[A-Z]{2}$/.test(targetCountry)) {
    throw new Error("Provide a valid uppercase two-letter country code, e.g. NG.");
  }
  if (!client || typeof client.from !== "function" || typeof client.rpc !== "function") {
    throw new Error("An authenticated Supabase client is required.");
  }

  const { data: isAdmin, error: adminError } = await client.rpc("is_admin");
  if (adminError) {
    throw new Error(`Could not verify administrator access: ${adminError.message}`);
  }
  if (isAdmin !== true) {
    throw new Error("Administrator access is required to validate draft products.");
  }

  const countries = await fetchRows(
    "countries",
    client.from("countries").select("*").eq("code", targetCountry).eq("is_active", true)
  );
  if (countries.length === 0) {
    throw new Error(`No active country configuration found for ${targetCountry}.`);
  }
  const country = countries[0];

  const products = await fetchRows(
    "products",
    client.from("products").select("*").eq("status", "draft")
  );
  if (products.length === 0) {
    return { country: targetCountry, total: 0, approvedForReview: 0, heldOrRejected: 0, results: [] };
  }

  const productIds = products.map((product) => product.id);
  const [offers, images, translations, sourceEvidence, descriptionEvidence] = await Promise.all([
    fetchRows("product_offers", client.from("product_offers").select("*")
      .in("product_id", productIds).eq("country_id", country.id).eq("is_active", true)),
    fetchRows("product_images", client.from("product_images").select("*")
      .in("product_id", productIds).eq("is_active", true).order("position", { ascending: true })),
    fetchRows("product_translations", client.from("product_translations").select("*")
      .in("product_id", productIds)),
    fetchRows("product_source_evidence", client.from("product_source_evidence").select("*")
      .in("product_id", productIds).order("observed_at", { ascending: false })),
    fetchRows("product_description_evidence", client.from("product_description_evidence").select("*")
      .in("product_id", productIds).order("observed_at", { ascending: false })),
  ]);

  const offerIds = offers.map((offer) => offer.id);
  const imageIds = images.map((image) => image.id);
  const programIds = [...new Set(offers.map((offer) => offer.affiliate_program_id))];
  const accountIds = [...new Set(offers.map((offer) => offer.affiliate_account_id).filter(Boolean))];

  const [priceHistory, programs, accounts, countryEvidence, imageEvidence, serviceAreas, programTerms] = await Promise.all([
    offerIds.length
      ? fetchRows("price_history", client.from("price_history").select("*")
          .in("product_offer_id", offerIds).order("observed_at", { ascending: false }))
      : Promise.resolve([]),
    programIds.length
      ? fetchRows("affiliate_programs", client.from("affiliate_programs").select("*").in("id", programIds))
      : Promise.resolve([]),
    accountIds.length
      ? fetchRows("affiliate_accounts", client.from("affiliate_accounts").select("*").in("id", accountIds))
      : Promise.resolve([]),
    offerIds.length
      ? fetchRows("offer_country_evidence", client.from("offer_country_evidence").select("*")
          .in("product_offer_id", offerIds).eq("country_id", country.id)
          .order("observed_at", { ascending: false }))
      : Promise.resolve([]),
    imageIds.length
      ? fetchRows("product_image_evidence", client.from("product_image_evidence").select("*")
          .in("product_image_id", imageIds).order("observed_at", { ascending: false }))
      : Promise.resolve([]),
    programIds.length
      ? fetchRows("affiliate_program_service_areas", client.from("affiliate_program_service_areas").select("*")
          .in("affiliate_program_id", programIds))
      : Promise.resolve([]),
    programIds.length
      ? fetchRows("affiliate_program_terms", client.from("affiliate_program_terms").select("*")
          .in("affiliate_program_id", programIds))
      : Promise.resolve([]),
  ]);

  const now = Date.now();
  const offersByProduct = groupBy(offers, "product_id");
  const imagesByProduct = groupBy(images, "product_id");
  const translationsByProduct = groupBy(translations, "product_id");
  const historyByOffer = groupBy(priceHistory, "product_offer_id");
  const programById = Object.fromEntries(programs.map((row) => [row.id, row]));
  const accountById = Object.fromEntries(accounts.map((row) => [row.id, row]));
  const serviceAreasByProgram = groupBy(serviceAreas, "affiliate_program_id");
  const termsByProgram = Object.fromEntries(
    programTerms.map((row) => [row.affiliate_program_id, row])
  );

  const sourceLatest = latestBy(sourceEvidence, (row) => `${row.product_id}|${row.affiliate_program_id}`);
  const countryLatest = latestBy(countryEvidence, (row) => `${row.product_offer_id}|${row.country_id}`);
  const imageLatest = latestBy(imageEvidence, (row) => row.product_image_id);
  const descriptionLatest = latestBy(descriptionEvidence, (row) => `${row.product_id}|${row.locale}`);

  const results = products.map((product) => {
    const productTranslations = translationsByProduct[product.id] ?? [];
    const translation =
      productTranslations.find((item) => item.locale === country.default_locale) ??
      productTranslations[0] ?? null;
    const locale = translation?.locale ?? country.default_locale;
    const productOffers = [...(offersByProduct[product.id] ?? [])].filter((offer) => {
      const restrictions = serviceAreasByProgram[offer.affiliate_program_id] ?? [];
      const terms = termsByProgram[offer.affiliate_program_id];

      // Every offer must have current, sourced advertiser terms explicitly
      // authorising the selected country. Missing terms fail closed.
      const termsCurrent = terms &&
        terms.verification_status === "verified" &&
        freshVerified({
          verification_status: terms.verification_status,
          verified_at: terms.reviewed_at,
          expires_at: terms.expires_at,
        }, now) &&
        validHttpUrl(terms.source_url);
      const allowedCountries = terms?.terms_data?.serviceable_country_codes;
      if (!termsCurrent || !Array.isArray(allowedCountries) || !allowedCountries.includes(targetCountry)) return false;

      // Every offer also needs an explicit current service-area approval.
      const areaApproved = restrictions.some((rule) =>
        rule.country_id === country.id && freshVerified(rule, now) && validHttpUrl(rule.source_url)
      );
      if (!areaApproved) return false;

      const startsAt = offer.starts_at ? Date.parse(offer.starts_at) : null;
      const endsAt = offer.ends_at ? Date.parse(offer.ends_at) : null;
      if (offer.availability !== "in_stock" ||
          (startsAt !== null && (!Number.isFinite(startsAt) || startsAt > now)) ||
          (endsAt !== null && (!Number.isFinite(endsAt) || endsAt <= now))) return false;
      return true;
    }).sort((a, b) => {
      const priority = (offer) => {
        const program = programById[offer.affiliate_program_id];
        const account = offer.affiliate_account_id ? accountById[offer.affiliate_account_id] : null;
        const source = sourceLatest.get(`${product.id}|${offer.affiliate_program_id}`);
        const countryRow = countryLatest.get(`${offer.id}|${country.id}`);
        const latestPrice = (historyByOffer[offer.id] ?? [])[0];
        const countryReady = freshVerified(countryRow, now) &&
          validHttpUrl(countryRow.source_url) &&
          countryRow.in_stock === true &&
          countryRow.delivery_available === true &&
          ["confirmed", "not_applicable"].includes(countryRow.tax_status) &&
          ["confirmed", "not_applicable"].includes(countryRow.import_status);
        const priceReady = freshVerified(latestPrice, now) &&
          validHttpUrl(latestPrice.evidence_url) &&
          Number(latestPrice.price) === Number(offer.price) &&
          latestPrice.currency_code === offer.currency_code;
        return (program?.is_active === true ? 8 : 0) +
          (account?.status === "active" ? 8 : 0) +
          (offer.link_validation_status === "valid" && validHttpUrl(offer.affiliate_url) ? 4 : 0) +
          (countryReady ? 4 : 0) +
          (priceReady ? 4 : 0) +
          (freshVerified(source, now) && validHttpUrl(source.source_url) ? 4 : 0);
      };
      return priority(b) - priority(a);
    });
    const productImages = imagesByProduct[product.id] ?? [];

    const countryOffers = productOffers.map((offer) => {
      const program = programById[offer.affiliate_program_id];
      const account = offer.affiliate_account_id ? accountById[offer.affiliate_account_id] : null;
      const countryRow = countryLatest.get(`${offer.id}|${country.id}`);
      const countryVerified = freshVerified(countryRow, now) &&
        validHttpUrl(countryRow.source_url) &&
        countryRow.in_stock === true &&
        countryRow.delivery_available === true &&
        ["confirmed", "not_applicable"].includes(countryRow.tax_status) &&
        ["confirmed", "not_applicable"].includes(countryRow.import_status);
      const history = historyByOffer[offer.id] ?? [];
      const mappedHistory = history.map((entry) => ({
        price: Number(entry.price),
        currency: entry.currency_code,
        observedAt: entry.observed_at,
        verifiedAt: entry.verified_at,
        expiresAt: entry.expires_at,
        evidenceUrl: entry.evidence_url,
        verified: entry.verification_status === "verified" &&
          validHttpUrl(entry.evidence_url),
      }));
      const latestPrice = history[0];
      const currentPrice = offer.price === null ? null : Number(offer.price);
      const currentPriceEvidenceMatches = !!latestPrice &&
        latestPrice.verification_status === "verified" &&
        freshVerified(latestPrice, now) &&
        validHttpUrl(latestPrice.evidence_url) &&
        Number(latestPrice.price) === currentPrice &&
        latestPrice.currency_code === offer.currency_code;

      return {
        countryCode: targetCountry,
        verified: countryVerified && currentPriceEvidenceMatches,
        verifiedAt: countryRow?.verified_at,
        expiresAt: countryRow?.expires_at,
        evidenceUrl: countryRow?.source_url,
        inStock: countryRow?.in_stock === true,
        deliverable: countryRow?.delivery_available === true,
        taxImportVerified: countryVerified,
        price: currentPrice,
        listPrice: offer.list_price === null ? null : Number(offer.list_price),
        currency: offer.currency_code,
        affiliateUrl: offer.affiliate_url ?? "",
        affiliateLinkVerified: offer.link_validation_status === "valid" &&
          Boolean(offer.link_validated_at) && validHttpUrl(offer.affiliate_url),
        affiliateAccountActive: account?.status === "active",
        affiliateProgramActive: program?.is_active === true,
        network: String(program?.network ?? "").toLowerCase(),
        serviceAreaApproved: (serviceAreasByProgram[offer.affiliate_program_id] ?? []).some((rule) =>
          rule.country_id === country.id && freshVerified(rule, now) && validHttpUrl(rule.source_url)
        ),
        productMatchStatus: offer.product_match_status,
        productMatchVerifiedAt: offer.product_match_verified_at,
        programTerms: (() => {
          const terms = termsByProgram[offer.affiliate_program_id];
          const current = terms && terms.verification_status === "verified" &&
            freshVerified({
              verification_status: terms.verification_status,
              verified_at: terms.reviewed_at,
              expires_at: terms.expires_at,
            }, now);
          return current ? {
            verified: true,
            termsName: terms.terms_name,
            sourceUrl: terms.source_url,
            reviewedAt: terms.reviewed_at,
            expiresAt: terms.expires_at,
            serviceableCountryCodes: terms.terms_data?.serviceable_country_codes ?? [],
            data: terms.terms_data,
          } : null;
        })(),
        priceHistory: mappedHistory,
      };
    });

    const selectedOffer = countryOffers[0] ?? null;
    const selectedProgramId = productOffers[0]?.affiliate_program_id;
    const sourceRow = selectedProgramId
      ? sourceLatest.get(`${product.id}|${selectedProgramId}`)
      : null;
    const sourceVerified = freshVerified(sourceRow, now) && validHttpUrl(sourceRow.source_url);

    const mappedImages = productImages.map((image) => {
      const evidence = imageLatest.get(image.id);
      const verified = freshVerified(evidence, now) &&
        evidence.authorization_status === "authorized" &&
        evidence.relevance_status === "relevant" &&
        evidence.image_valid === true &&
        typeof evidence.attribution_text === "string" &&
        evidence.attribution_text.trim().length > 0 &&
        validHttpUrl(evidence.source_url);
      return {
        url: image.image_url,
        verified,
        relevant: evidence?.relevance_status === "relevant",
        authorized: evidence?.authorization_status === "authorized",
        attributionText: evidence?.attribution_text ?? "",
        verifiedAt: evidence?.verified_at,
        expiresAt: evidence?.expires_at,
        evidenceUrl: evidence?.source_url,
        altText: image.alt_text ?? "",
      };
    });

    const descriptionRow = descriptionLatest.get(`${product.id}|${locale}`);
    const description = translation?.description ?? "";
    const descriptionVerified = freshVerified(descriptionRow, now) &&
      validHttpUrl(descriptionRow.source_url) &&
      typeof descriptionRow.description_hash === "string" &&
      descriptionRow.description_hash.toLowerCase() === descriptionHash(description);

    const validationProduct = {
      id: product.id,
      sourceActive: product.source_active === true,
      advertiserCountryApproved: selectedOffer?.serviceAreaApproved === true,
      productMatchStatus: selectedOffer?.productMatchStatus ?? null,
      productMatchVerifiedAt: selectedOffer?.productMatchVerifiedAt ?? null,
      slug: product.slug,
      name: translation?.name ?? product.slug,
      description,
      descriptionVerified,
      descriptionEvidenceFresh: descriptionVerified,
      descriptionEvidenceUrl: descriptionRow?.source_url ?? "",
      rating: sourceVerified ? Number(sourceRow.rating) : undefined,
      reviewCount: sourceVerified ? Number(sourceRow.review_count) : undefined,
      sellerPositiveRating: sourceVerified ? Number(sourceRow.seller_positive_rating) : undefined,
      sellerMonthsSelling: sourceVerified ? Number(sourceRow.seller_months_selling) : undefined,
      network: selectedOffer?.network ?? "",
      badgeCapabilityVerified: sourceVerified,
      badgeCheckAvailable: sourceVerified ? sourceRow.badge_check_available : undefined,
      trustBadges: sourceVerified && Array.isArray(sourceRow.seller_badges)
        ? sourceRow.seller_badges : [],
      currentPrice: selectedOffer?.price ?? undefined,
      currency: selectedOffer?.currency ?? "",
      claimedDiscountPercent: selectedOffer &&
        selectedOffer.listPrice !== null &&
        selectedOffer.price !== null &&
        Number.isFinite(selectedOffer.listPrice) &&
        Number.isFinite(selectedOffer.price) &&
        selectedOffer.listPrice > 0
          ? ((selectedOffer.listPrice - selectedOffer.price) / selectedOffer.listPrice) * 100
          : undefined,
      priceHistory: selectedOffer?.priceHistory ?? [],
      countryOffers: countryOffers.map((offer) => ({
        countryCode: offer.countryCode,
        verified: offer.verified,
        verifiedAt: offer.verifiedAt,
        expiresAt: offer.expiresAt,
        evidenceUrl: offer.evidenceUrl,
        inStock: offer.inStock,
        deliverable: offer.deliverable,
        taxImportVerified: offer.taxImportVerified,
        price: offer.price,
        currency: offer.currency,
      })),
      images: mappedImages,
      affiliateUrl: selectedOffer?.affiliateUrl ?? "",
      affiliateLinkVerified: selectedOffer?.affiliateLinkVerified ?? false,
      affiliateAccountActive: selectedOffer?.affiliateAccountActive ?? false,
      affiliateProgramActive: selectedOffer?.affiliateProgramActive ?? false,
      affiliateProgramTerms: selectedOffer?.programTerms ?? null,
    };

    const validation = validateProduct(validationProduct, targetCountry, { now });
    const limitations = [];
    if (!selectedOffer?.programTerms) limitations.push("No current verified advertiser terms authorising this country.");
    if (!selectedOffer?.serviceAreaApproved) limitations.push("No current verified advertiser service-area approval for this country.");
    if (!product.source_active) limitations.push("The marketplace product source is not marked active.");
    if (selectedOffer?.network === "jumia" && selectedOffer?.productMatchStatus !== "matched") limitations.push("The Jumia product identity has not been verified as a match.");
    if (!sourceVerified) limitations.push("No current verified seller/product evidence for the selected affiliate program.");
    if (!descriptionVerified) limitations.push("No current description evidence matching the selected translation.");
    if (!selectedOffer?.taxImportVerified) limitations.push("No current verified country stock, delivery, tax and import evidence.");
    if (!mappedImages.some((image) => image.verified)) limitations.push("No current authorised, relevant image with valid source and attribution evidence.");
    if (!selectedOffer?.affiliateAccountActive) limitations.push("The linked affiliate account is missing or not active.");
    if (!selectedOffer?.affiliateProgramActive) limitations.push("The affiliate program is not active.");
    return {
      productId: product.id,
      slug: product.slug,
      country: targetCountry,
      status: validation.status,
      validation,
      affiliateProgramTerms: selectedOffer?.programTerms ?? null,
      evidenceLimitations: limitations,
    };
  });

  return {
    country: targetCountry,
    total: results.length,
    approvedForReview: results.filter((item) => item.status === "approved_for_publication_review").length,
    heldOrRejected: results.filter((item) => item.status !== "approved_for_publication_review").length,
    results,
  };
}
