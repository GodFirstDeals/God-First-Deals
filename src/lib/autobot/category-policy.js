/**
 * Configurable product-category policy for marketplace imports.
 *
 * Only explicitly mapped ordinary consumer categories are accepted. Unknown,
 * ambiguous, or unmapped marketplace categories are held for review. Adding a
 * category requires an intentional code/config change and a test.
 */
const CATEGORY_ALIASES = Object.freeze({
  "apparel": "fashion",
  "clothing": "fashion",
  "clothes": "fashion",
  "fashion": "fashion",
  "footwear": "shoes",
  "shoes": "shoes",
  "bags": "bags-and-luggage",
  "luggage": "bags-and-luggage",
  "travel-accessories": "bags-and-luggage",
  "jewelry": "jewelry-and-watches",
  "watches": "jewelry-and-watches",
  "jewellery": "jewelry-and-watches",
  "accessories": "fashion-accessories",
  "fashion-accessories": "fashion-accessories",
  "beauty": "beauty-and-personal-care",
  "personal-care": "beauty-and-personal-care",
  "beauty-and-personal-care": "beauty-and-personal-care",
  "home": "home-and-living",
  "home-and-living": "home-and-living",
  "home-decor": "home-decor",
  "furniture": "furniture",
  "kitchen": "kitchen-and-dining",
  "kitchen-and-dining": "kitchen-and-dining",
  "bedding": "bedding-and-bath",
  "bath": "bedding-and-bath",
  "bedding-and-bath": "bedding-and-bath",
  "storage": "home-storage-and-organization",
  "organization": "home-storage-and-organization",
  "home-storage-and-organization": "home-storage-and-organization",
  "appliances": "home-appliances",
  "home-appliances": "home-appliances",
  "lighting": "lighting",
  "garden": "garden-and-outdoor-living",
  "outdoor-living": "garden-and-outdoor-living",
  "garden-and-outdoor-living": "garden-and-outdoor-living",
  "electronics": "consumer-electronics",
  "consumer-electronics": "consumer-electronics",
  "computers": "computers-and-accessories",
  "computing": "computers-and-accessories",
  "computers-and-accessories": "computers-and-accessories",
  "phones": "phones-and-accessories",
  "mobile-phones": "phones-and-accessories",
  "phones-and-accessories": "phones-and-accessories",
  "audio": "audio-and-headphones",
  "headphones": "audio-and-headphones",
  "audio-and-headphones": "audio-and-headphones",
  "cameras": "cameras-and-photography",
  "photography": "cameras-and-photography",
  "cameras-and-photography": "cameras-and-photography",
  "office": "office-supplies",
  "office-supplies": "office-supplies",
  "stationery": "stationery-and-school-supplies",
  "school-supplies": "stationery-and-school-supplies",
  "stationery-and-school-supplies": "stationery-and-school-supplies",
  "books": "books-and-media",
  "media": "books-and-media",
  "books-and-media": "books-and-media",
  "toys": "toys-and-games",
  "games": "toys-and-games",
  "toys-and-games": "toys-and-games",
  "educational-toys": "educational-products",
  "educational-products": "educational-products",
  "baby": "baby-and-child-care",
  "baby-products": "baby-and-child-care",
  "child-care": "baby-and-child-care",
  "baby-and-child-care": "baby-and-child-care",
  "sports": "sports-and-fitness",
  "fitness": "sports-and-fitness",
  "sports-and-fitness": "sports-and-fitness",
  "outdoor-recreation": "outdoor-recreation",
  "recreation": "outdoor-recreation",
  "musical-instruments": "musical-instruments",
  "music": "musical-instruments",
  "arts-and-crafts": "arts-and-crafts",
  "crafts": "arts-and-crafts",
  "pet-supplies": "pet-supplies",
  "pets": "pet-supplies",
  "automotive-accessories": "automotive-accessories",
  "car-accessories": "automotive-accessories",
  "motorcycle-accessories": "automotive-accessories",
  "packaged-food": "packaged-food-and-pantry",
  "pantry": "packaged-food-and-pantry",
  "packaged-food-and-pantry": "packaged-food-and-pantry",
});

export const AUTOBOT_PRODUCT_CATEGORIES = Object.freeze([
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
  "packaged-food-and-pantry",
]);

function normalise(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Returns a canonical category only for an explicitly approved mapping.
 * Unknown marketplace taxonomy values are never guessed.
 */
export function resolveAutobotCategory(value) {
  const key = normalise(value);
  const category = CATEGORY_ALIASES[key] ?? null;
  return category && AUTOBOT_PRODUCT_CATEGORIES.includes(category) ? category : null;
}

export function isAutobotCategoryAllowed(value) {
  return resolveAutobotCategory(value) !== null;
}
