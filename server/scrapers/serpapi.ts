import { nullableNumber, nullableString } from "../utils";
import { parseDiscount, parsePrice, parseProductIdsFromUrl, parseRating, parseReviewCount } from "./parsers";
import { filterDiamondRingProducts } from "./diamondRing";
import { appendUniqueProducts, countNewProducts, isAllPagesRequest, pageLimitForRequest } from "./paging";
import type { ScrapedProduct, Scraper, ScrapeRequest, ScrapeResult } from "./types";

const SERPAPI_PAGE_SIZE = Number(process.env.SERPAPI_PAGE_SIZE ?? 60);
const REGION_CONFIG = {
  US: { gl: "us", hl: "en", googleDomain: "google.com", currency: "USD" },
  AU: { gl: "au", hl: "en", googleDomain: "google.com.au", currency: "AUD" }
} as const;

type SerpApiShoppingItem = Record<string, unknown>;
type SerpApiShoppingSection = {
  item: SerpApiShoppingItem;
  section: "shopping_results" | "categorized_shopping_results";
  category?: string | null;
};
type SerpApiResponse = Record<string, unknown> & {
  inline_shopping_results?: SerpApiShoppingItem[];
  shopping_results?: SerpApiShoppingItem[];
  categorized_shopping_results?: Array<Record<string, unknown>>;
  serpapi_pagination?: {
    next?: string;
  };
};

function getText(item: SerpApiShoppingItem, keys: string[]) {
  for (const key of keys) {
    const value = nullableString(item[key]);
    if (value) return value;
  }
  return null;
}

function getNumber(item: SerpApiShoppingItem, keys: string[]) {
  for (const key of keys) {
    const value = parseSerpApiNumber(item[key]);
    if (value !== null) return value;
  }
  return null;
}

function isGoogleShoppingNavigationLink(value: string | null) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return /(^|\.)google\./i.test(url.hostname) && (
      /\/shopping\//i.test(url.pathname) ||
      url.searchParams.get("ibp") === "oshop" ||
      url.searchParams.get("udm") === "28"
    );
  } catch {
    return false;
  }
}

function parseSerpApiNumber(value: unknown) {
  const direct = nullableNumber(value);
  if (direct !== null) return direct;
  const text = nullableString(value);
  if (!text) return null;
  const match = text.match(/([0-9][0-9,.]*)(K|M)?/i);
  if (!match) return null;
  const base = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(base)) return null;
  const suffix = match[2]?.toUpperCase();
  return Math.round(base * (suffix === "M" ? 1_000_000 : suffix === "K" ? 1_000 : 1));
}

function collectShoppingSections(json: SerpApiResponse): SerpApiShoppingSection[] {
  const sections: SerpApiShoppingSection[] = [];

  for (const item of json.shopping_results ?? []) {
    sections.push({ item, section: "shopping_results" });
  }

  for (const category of json.categorized_shopping_results ?? []) {
    const title = getText(category, ["title", "category", "name"]);
    const results = Array.isArray(category.shopping_results) ? category.shopping_results : [];
    for (const item of results.filter((value): value is SerpApiShoppingItem => Boolean(value) && typeof value === "object")) {
      sections.push({ item, section: "categorized_shopping_results", category: title });
    }
  }

  return sections;
}

function nextPageUrl(json: SerpApiResponse, key: string) {
  const next = nullableString(json.serpapi_pagination?.next);
  if (!next) return null;
  try {
    const url = new URL(next);
    if (!url.searchParams.has("api_key")) url.searchParams.set("api_key", key);
    return url;
  } catch {
    return null;
  }
}

function parseItem(input: SerpApiShoppingSection, position: number, currency: string): ScrapedProduct | null {
  const { item, section, category } = input;
  const title = getText(item, ["title", "name"]);
  if (!title) return null;

  const directLink = getText(item, ["link"]);
  const rawGoogleProductLink = getText(item, ["product_link", "serpapi_product_api", "serpapi_immersive_product_api"]);
  const googleProductLink =
    (rawGoogleProductLink && isGoogleShoppingNavigationLink(rawGoogleProductLink) ? rawGoogleProductLink : null) ??
    (directLink && isGoogleShoppingNavigationLink(directLink) ? directLink : null);
  const productLink = directLink && !isGoogleShoppingNavigationLink(directLink) ? directLink : null;
  const price = getNumber(item, ["extracted_price"]) ?? parsePrice(item.price);
  const originalPrice = getNumber(item, ["extracted_old_price", "extracted_original_price"]) ?? parsePrice(item.old_price);
  const ids = parseProductIdsFromUrl(googleProductLink ?? rawGoogleProductLink ?? directLink);
  const productId = getText(item, ["product_id", "product_id_v2", "serpapi_product_id"]) ?? ids.googleProductId;
  const offerId = getText(item, ["offer_id", "headline_offer_doc_id", "headlineOfferDocid"]) ?? ids.offerId;
  const text = JSON.stringify(item);

  const discount = parseDiscount(price, originalPrice);
  return {
    title,
    brand: getText(item, ["brand"]),
    price,
    currency: price ? currency : null,
    originalPrice,
    discountAmount: discount.discountAmount,
    discountPercent: discount.discountPercent,
    rating: getNumber(item, ["rating"]) ?? parseRating(text),
    reviewCount: getNumber(item, ["reviews", "review_count"]) ?? parseReviewCount(text),
    sku: getText(item, ["sku"]) ?? ids.sku,
    productCode: getText(item, ["product_code"]),
    googleProductId: productId,
    offerId,
    merchant: getText(item, ["source", "seller", "merchant", "store"]),
    productLink,
    googleShoppingLink: googleProductLink ? ids.normalizedUrl ?? googleProductLink : null,
    imageUrl: getText(item, ["thumbnail", "image", "image_url"]),
    isAd: false,
    position,
    raw: {
      source: "serpapi-google-shopping",
      section,
      category,
      googleProductId: productId,
      item
    }
  };
}

function buildInitialUrl(request: ScrapeRequest, key: string) {
  const regionConfig = REGION_CONFIG[request.region] ?? REGION_CONFIG.US;
  const url = new URL("https://serpapi.com/search.json");
  url.searchParams.set("engine", "google_shopping");
  url.searchParams.set("q", request.query);
  url.searchParams.set("google_domain", regionConfig.googleDomain);
  url.searchParams.set("gl", regionConfig.gl);
  url.searchParams.set("hl", regionConfig.hl);
  url.searchParams.set("device", "desktop");
  url.searchParams.set("api_key", key);
  url.searchParams.set("num", String(SERPAPI_PAGE_SIZE));
  return url;
}

export const serpApiScraper: Scraper = {
  provider: "serpapi",
  async scrape(request: ScrapeRequest): Promise<ScrapeResult> {
    const key = request.serpApiKey ?? process.env.SERPAPI_KEY;
    if (!key) throw new Error("SERPAPI_KEY is required when SCRAPER_PROVIDER=serpapi");

    const items: ScrapedProduct[] = [];
    const seenProducts = new Set<string>();
    const seenCandidates = new Set<string>();
    let rawCount = 0;
    let adsSkipped = 0;
    const allPages = isAllPagesRequest(request.pages);
    const pageLimit = pageLimitForRequest(request.pages);
    const regionConfig = REGION_CONFIG[request.region] ?? REGION_CONFIG.US;
    let url: URL | null = buildInitialUrl(request, key);

    for (let page = 0; page < pageLimit; page += 1) {
      if (!url) break;

      const response = await fetch(url);
      const json = (await response.json()) as SerpApiResponse;
      if (!response.ok || json.error) {
        throw new Error(String(json.error ?? `SerpAPI HTTP ${response.status}`));
      }

      const inlineResults = json.inline_shopping_results ?? [];
      const shoppingResults = collectShoppingSections(json);
      rawCount += shoppingResults.length;
      adsSkipped += inlineResults.length;

      const pageItems: ScrapedProduct[] = [];
      for (const item of shoppingResults) {
        const product = parseItem(item, items.length + pageItems.length + 1, regionConfig.currency);
        if (product) pageItems.push(product);
      }
      const candidateAdded = countNewProducts(pageItems, seenCandidates);
      const filteredItems = filterDiamondRingProducts(pageItems);
      appendUniqueProducts(items, filteredItems, seenProducts);

      url = nextPageUrl(json, key);
      if (allPages && page > 0 && (shoppingResults.length === 0 || candidateAdded === 0)) break;
      if (!allPages && page + 1 >= pageLimit) break;
    }

    return {
      provider: this.provider,
      items,
      adsSkipped,
      rawCount,
      uniqueCandidateCount: seenCandidates.size
    };
  }
};
