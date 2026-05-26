import type { ScrapedProduct } from "./types";

const DEFAULT_ALL_PAGES_LIMIT = 100;
const HARD_ALL_PAGES_LIMIT = 500;

export function isAllPagesRequest(pages: number) {
  return pages <= 0;
}

export function pageLimitForRequest(pages: number) {
  if (!isAllPagesRequest(pages)) return pages;
  const configured = Number(process.env.CRAWL_ALL_MAX_PAGES ?? DEFAULT_ALL_PAGES_LIMIT);
  if (!Number.isFinite(configured) || configured <= 0) return DEFAULT_ALL_PAGES_LIMIT;
  return Math.min(Math.floor(configured), HARD_ALL_PAGES_LIMIT);
}

export function scrapedProductKey(item: ScrapedProduct) {
  if (item.googleProductId) return `google:${item.googleProductId}`;
  if (item.productCode) return `code:${item.productCode}`;
  if (item.sku) return `sku:${item.sku}`;
  if (item.offerId) return `offer:${item.offerId}`;
  return [item.title, item.merchant, item.productLink, item.imageUrl, item.price]
    .filter((value) => value !== undefined && value !== null && value !== "")
    .join("|")
    .toLowerCase();
}

export function appendUniqueProducts(target: ScrapedProduct[], source: ScrapedProduct[], seen: Set<string>) {
  let added = 0;
  for (const item of source) {
    const key = scrapedProductKey(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    target.push(item);
    added += 1;
  }
  return added;
}

export function countNewProducts(source: ScrapedProduct[], seen: Set<string>) {
  let added = 0;
  for (const item of source) {
    const key = scrapedProductKey(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    added += 1;
  }
  return added;
}
