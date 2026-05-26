import { normalizeSpace } from "../utils";
import type { ScrapedProduct } from "./types";

const RING_PATTERN = /\b(rings?|bands?)\b/i;
const NON_RING_JEWELRY_PATTERN =
  /\b(bracelets?|bangles?|charms?|necklaces?|pendants?|earrings?|hoops?|huggies?|studs?|anklets?|beads?|enhancers?|brooch(?:es)?|pins?)\b/i;
const NON_JEWELRY_RING_PATTERN = /\b(key\s+rings?|phone\s+rings?|ring\s+dishes?|ring\s+holders?|napkin\s+rings?)\b/i;

export function isDiamondRingProduct(item: Pick<ScrapedProduct, "title">) {
  const title = normalizeSpace(item.title).toLowerCase();
  if (!title) return false;
  if (NON_RING_JEWELRY_PATTERN.test(title)) return false;
  if (NON_JEWELRY_RING_PATTERN.test(title)) return false;
  return RING_PATTERN.test(title);
}

export function filterDiamondRingProducts(items: ScrapedProduct[]) {
  return items.filter(isDiamondRingProduct);
}
