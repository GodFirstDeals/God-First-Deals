
import { validateProduct } from './validation.js';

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

  if (error) {
    throw new Error(`Could not read ${table}: ${error.message}`);
  }

  return data ?? [];
}

/**
 * Read and validate draft products for one country.
 * This function does not publish or modify database records.
 *
 * Requires an authenticated administrator Supabase client.
 * Never expose a service-role key in browser code.
 */
export async function validateDraftProductsForCountry(targetCountry, client) {
  if (
    typeof targetCountry !== 'string' ||
    !/^[A-Z]{2}$/.test(targetCountry)
  ) {
    throw new Error('Provide a valid uppercase two-letter country code, e.g. NG.');
  }

  if (
    !client ||
    typeof client.from !== 'function' ||
    typeof client.rpc !== 'function'
  ) {
    throw new Error('An authenticated Supabase client is required.');
  }

  const { data: isAdmin, error: adminError } = await client.rpc('is_admin');

  if (adminError) {
    throw new Error(`Could not verify administrator access: ${adminError.message}`);
  }

  if (isAdmin !== true) {
    throw new Error('Administrator access is required to validate draft products.');
  }

  const countries = await fetchRows(
    'countries',
    client.from('countries')
      .select('*')
      .eq('code', targetCountry)
      .eq('is_active', true)
  );

  if (countries.length === 0) {
    throw new Error(`No active country configuration found for ${targetCountry}.`);
  }

  const country = countries[0];

  const products = await fetchRows(
    'products',
    client.from('products')
      .select('*')
      .eq('status', 'draft')
  );

  if (products.length === 0) {
    return {
      country: targetCountry,
      total: 0,
      approvedForReview: 0,
      heldOrRejected: 0,
      results: [],
    };
  }

  const productIds = products.map((product) => product.id);

  const [offers, images, translations] = await Promise.all([
    fetchRows(
      'product_offers',
      client.from('product_offers')
        .select('*')
        .in('product_id', productIds)
        .eq('country_id', country.id)
        .eq('is_active', true)
    ),
    fetchRows(
      'product_images',
      client.from('product_images')
        .select('*')
        .in('product_id', productIds)
        .eq('is_active', true)
        .order('position', { ascending: true })
    ),
    fetchRows(
      'product_translations',
      client.from('product_translations')
        .select('*')
        .in('product_id', productIds)
    ),
  ]);

  const offerIds = offers.map((offer) => offer.id);
  const programIds = [...new Set(
    offers.map((offer) => offer.affiliate_program_id)
  )];
  const accountIds = [...new Set(
    offers.map((offer) => offer.affiliate_account_id).filter(Boolean)
  )];

  const [priceHistory, programs, accounts] = await Promise.all([
    offerIds.length
      ? fetchRows(
          'price_history',
          client.from('price_history')
            .select('*')
            .in('product_offer_id', offerIds)
            .order('observed_at', { ascending: true })
        )
      : Promise.resolve([]),

    programIds.length
      ? fetchRows(
          'affiliate_programs',
          client.from('affiliate_programs')
            .select('*')
            .in('id', programIds)
        )
      : Promise.resolve([]),

    accountIds.length
      ? fetchRows(
          'affiliate_accounts',
          client.from('affiliate_accounts')
            .select('*')
            .in('id', accountIds)
        )
      : Promise.resolve([]),
  ]);

  const offersByProduct = groupBy(offers, 'product_id');
  const imagesByProduct = groupBy(images, 'product_id');
  const translationsByProduct = groupBy(translations, 'product_id');
  const historyByOffer = groupBy(priceHistory, 'product_offer_id');

  const programById = Object.fromEntries(
    programs.map((program) => [program.id, program])
  );
  const accountById = Object.fromEntries(
    accounts.map((account) => [account.id, account])
  );

  const results = products.map((product) => {
    const productTranslations = translationsByProduct[product.id] ?? [];

    const translation =
      productTranslations.find(
        (item) => item.locale === country.default_locale
      ) ??
      productTranslations[0] ??
      null;

    const productOffers = offersByProduct[product.id] ?? [];
    const productImages = imagesByProduct[product.id] ?? [];

    const countryOffers = productOffers.map((offer) => {
      const program = programById[offer.affiliate_program_id];
      const account = accountById[offer.affiliate_account_id];
      const offerHistory = historyByOffer[offer.id] ?? [];

      return {
        countryCode: targetCountry,
        verified: false,
        inStock: offer.availability === 'in_stock',
        deliverable: false,
        price: offer.price === null ? null : Number(offer.price),
        currency: offer.currency_code,
        affiliateUrl: offer.affiliate_url ?? '',
        affiliateLinkVerified:
          offer.link_validation_status === 'valid' &&
          Boolean(offer.link_validated_at),
        network: program?.network ?? '',
        affiliateAccountActive: account?.status === 'active',
        priceHistory: offerHistory.map((entry) => ({
          price: Number(entry.price),
          currency: entry.currency_code,
          observedAt: entry.observed_at,
          verified: false,
        })),
      };
    });

    const selectedOffer = countryOffers[0] ?? null;

    const validationProduct = {
      id: product.id,
      slug: product.slug,
      name: translation?.name ?? product.slug,
      description: translation?.description ?? '',
      descriptionVerified: false,

      rating: undefined,
      reviewCount: undefined,
      sellerPositiveRating: undefined,
      sellerMonthsSelling: undefined,

      network: selectedOffer?.network ?? '',
      badgeCapabilityVerified: false,
      trustBadgeCheckAvailable: true,
      trustBadges: [],

      currentPrice: selectedOffer?.price ?? undefined,
      currency: selectedOffer?.currency ?? '',
      claimedDiscountPercent: undefined,
      priceHistory: selectedOffer?.priceHistory ?? [],

      countryOffers: countryOffers.map((offer) => ({
        countryCode: offer.countryCode,
        verified: offer.verified,
        inStock: offer.inStock,
        deliverable: offer.deliverable,
        price: offer.price,
        currency: offer.currency,
      })),

      images: productImages.map((image) => ({
        url: image.image_url,
        verified: false,
        relevant: false,
        altText: image.alt_text ?? '',
      })),

      affiliateUrl: selectedOffer?.affiliateUrl ?? '',
      affiliateLinkVerified:
        selectedOffer?.affiliateLinkVerified ?? false,
    };

    const validation = validateProduct(validationProduct, targetCountry);

    return {
      productId: product.id,
      slug: product.slug,
      country: targetCountry,
      status: validation.status,
      validation,
      evidenceLimitations: [
        'Product rating and review count are not stored in the current products schema.',
        'Seller rating and selling history are not stored in the current schema.',
        'Trust-badge evidence is not stored in the current schema.',
        'Delivery verification is not stored in the current offer schema.',
        'Image verification and relevance are not established by the image URL alone.',
        'Price-history rows do not contain a source-verification field.',
        'Description source verification is not established by the current schema.',
      ],
    };
  });

  return {
    country: targetCountry,
    total: results.length,
    approvedForReview: results.filter(
      (item) => item.status === 'approved_for_publication_review'
    ).length,
    heldOrRejected: results.filter(
      (item) => item.status !== 'approved_for_publication_review'
    ).length,
    results,
  };
}
