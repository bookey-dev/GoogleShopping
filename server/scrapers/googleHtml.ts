import * as cheerio from "cheerio";
import type { Element } from "domhandler";
import { normalizeSpace, nullableString } from "../utils";
import {
  looksLikeAd,
  parseAllPrices,
  parseDiscount,
  parsePrice,
  parseProductIdsFromUrl,
  parseRating,
  parseReviewCount
} from "./parsers";
import { filterDiamondRingProducts } from "./diamondRing";
import { appendUniqueProducts, countNewProducts, isAllPagesRequest, pageLimitForRequest } from "./paging";
import type { ScrapedProduct, Scraper, ScrapeRequest, ScrapeResult } from "./types";

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const DEFAULT_GOOGLE_SHOPPING_PAGE_SIZE = 40;

export function googleShoppingPageSize() {
  const configured = Number(process.env.GOOGLE_SHOPPING_PAGE_SIZE ?? DEFAULT_GOOGLE_SHOPPING_PAGE_SIZE);
  if (!Number.isFinite(configured) || configured <= 0) return DEFAULT_GOOGLE_SHOPPING_PAGE_SIZE;
  return Math.min(Math.floor(configured), 100);
}

export function buildShoppingUrl(query: string, start = 0) {
  const url = new URL("https://www.google.com/search");
  url.searchParams.set("gl", "us");
  url.searchParams.set("hl", "en");
  url.searchParams.set("num", String(googleShoppingPageSize()));
  url.searchParams.set("q", query);
  url.searchParams.set("udm", "28");
  url.searchParams.set("shopmd", "1");
  url.searchParams.set("ip", "1");
  if (start > 0) url.searchParams.set("start", String(start));
  return url.toString();
}

function resolveGoogleHref(href: string | undefined) {
  if (!href) return null;
  try {
    const url = new URL(href, "https://www.google.com");
    const target = url.searchParams.get("url") || url.searchParams.get("q");
    if (url.pathname === "/url" && target) return target;
    return url.toString();
  } catch {
    return href;
  }
}

function isFilterHref(href: string | undefined) {
  if (!href) return true;
  try {
    const url = new URL(href, "https://www.google.com");
    return url.pathname === "/search" && (url.searchParams.has("shoprs") || url.searchParams.has("tbs"));
  } catch {
    return /[?&](shoprs|tbs)=/i.test(href);
  }
}

function findProductCard($: cheerio.CheerioAPI, start: cheerio.Cheerio<Element>) {
  let current = start;
  for (let depth = 0; depth < 8; depth += 1) {
    const text = normalizeSpace(current.text());
    if (parsePrice(text) && text.length < 2200) return current;
    const parent = current.parent();
    if (!parent.length) break;
    current = parent;
  }
  return start.parent();
}

function firstText($card: cheerio.Cheerio<Element>, selectors: string[]) {
  for (const selector of selectors) {
    const value = normalizeSpace($card.find(selector).first().text());
    if (value) return value;
  }
  return null;
}

function cleanProductTitle(value: unknown) {
  const text = normalizeSpace(value);
  if (!text || /filter\.?\s*(not selected|selected)?/i.test(text)) return null;
  if (/^(for\s+from|free delivery|free shipping|under\s+\$|over\s+\$|\$[0-9])/i.test(text)) return null;

  const priceIndex = text.search(/\$[0-9]/);
  const candidate = normalizeSpace(priceIndex > 4 ? text.slice(0, priceIndex) : text);
  if (!candidate || candidate.length < 5 || candidate.length > 220) return null;
  if (/^(under|over|\$ min|\$ max|go|see more|sort by|refine results)$/i.test(candidate)) return null;
  return candidate;
}

function extractTitle($card: cheerio.Cheerio<Element>, $anchor: cheerio.Cheerio<Element>) {
  const structuredTitle = firstText($card, [
    "h3",
    "[role='heading']",
    ".tAxDx",
    ".EI11Pd",
    ".gkQHve",
    ".sh-np__product-title"
  ]);
  if (cleanProductTitle(structuredTitle)) return cleanProductTitle(structuredTitle);

  const aria = nullableString($anchor.attr("aria-label"));
  if (cleanProductTitle(aria)) return cleanProductTitle(aria);

  const imageAlt = nullableString($card.find("img[alt]").first().attr("alt"));
  if (cleanProductTitle(imageAlt)) return cleanProductTitle(imageAlt);

  const anchorText = normalizeSpace($anchor.text());
  if (cleanProductTitle(anchorText)) return cleanProductTitle(anchorText);

  const cardTextTitle = cleanProductTitle($card.text());
  if (cardTextTitle) return cardTextTitle;

  const lines = normalizeSpace($card.text())
    .split(/(?<=\.)\s+|\s{2,}/)
    .map((item) => item.trim())
    .filter(Boolean);
  return lines.find((line) => !line.includes("$") && line.length > 8 && line.length < 180) ?? null;
}

function extractMerchant($card: cheerio.Cheerio<Element>) {
  const structured = firstText($card, [".aULzUe", ".sh-np__seller-container", ".IuHnof", ".E5ocAb"]);
  if (structured) return structured;
  const text = normalizeSpace($card.text());
  const match = text.match(/\$[0-9][0-9,]*(?:\.[0-9]{2})?\s*([A-Z][A-Za-z0-9 '&.-]{2,70}?)(?:\s*\(|\s+Free\b|\s+Gold\b|\s+Silver\b|\s+White\b|\s+Yellow\b|$)/);
  return match ? normalizeSpace(match[1]) : null;
}

function extractImage($card: cheerio.Cheerio<Element>) {
  const src =
    nullableString($card.find("img[src^='http']").first().attr("src")) ??
    nullableString($card.find("img[data-src^='http']").first().attr("data-src")) ??
    nullableString($card.find("img").first().attr("src"));
  return src;
}

function isProductCandidate($: cheerio.CheerioAPI, anchor: Element) {
  const href = $(anchor).attr("href") ?? "";
  if (!href || href.startsWith("#") || href.startsWith("javascript:")) return false;
  if (isFilterHref(href)) return false;
  if (looksLikeAd("", href)) return true;
  const card = findProductCard($, $(anchor));
  const text = normalizeSpace(card.text());
  const label = normalizeSpace([$(anchor).text(), $(anchor).attr("aria-label"), text].join(" "));
  if (/filter\.?\s*(not selected|selected)?/i.test(label)) return false;
  if (/Refine results/i.test(label)) return false;
  return Boolean(parsePrice(text));
}

function extractProduct($: cheerio.CheerioAPI, anchor: Element, position: number, source = "google-udm28-html"): ScrapedProduct | null {
  const $anchor = $(anchor);
  const href = resolveGoogleHref($anchor.attr("href"));
  const $card = findProductCard($, $anchor);
  const text = normalizeSpace($card.text());

  if (!href || looksLikeAd(text, href)) return null;

  const title = extractTitle($card, $anchor);
  if (!title) return null;

  const prices = parseAllPrices(text);
  const price = parsePrice(text);
  const originalPrice = prices.length > 1 && price ? Math.max(...prices.filter((item) => item >= price)) : null;
  const ids = parseProductIdsFromUrl(href);
  const discount = parseDiscount(price, originalPrice);

  return {
    title,
    brand: null,
    price,
    currency: price ? "USD" : null,
    originalPrice,
    discountAmount: discount.discountAmount,
    discountPercent: discount.discountPercent,
    rating: parseRating(text),
    reviewCount: parseReviewCount(text),
    sku: ids.sku,
    googleProductId: ids.googleProductId,
    offerId: ids.offerId,
    merchant: extractMerchant($card),
    productLink: href,
    googleShoppingLink: ids.normalizedUrl,
    imageUrl: extractImage($card),
    isAd: false,
    position,
    raw: {
      source,
      href,
      text: text.slice(0, 1000)
    }
  };
}

function collectProductAnchors($: cheerio.CheerioAPI) {
  const records: Array<{ anchor: Element; isSponsoredSection: boolean }> = [];
  let section: "unknown" | "sponsored" | "organic" = "unknown";

  function walk(element: Element) {
    const $element = $(element);
    const directText = normalizeSpace(
      $element
        .contents()
        .toArray()
        .filter((child) => child.type === "text")
        .map((child) => ("data" in child ? child.data : ""))
        .join(" ")
    );
    const elementText = normalizeSpace($element.text());
    const headingText = directText || (elementText.length <= 80 ? elementText : "");

    if (/Sponsored products/i.test(headingText)) section = "sponsored";
    if (/(All|Browse) products/i.test(headingText)) section = "organic";

    if (element.tagName === "a" && isProductCandidate($, element)) {
      records.push({ anchor: element, isSponsoredSection: section === "sponsored" });
    }

    $element.children().each((_, child) => walk(child));
  }

  $("body")
    .children()
    .each((_, child) => walk(child));

  return records;
}

async function fetchGoogleShoppingPage(url: string) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Number(process.env.GOOGLE_FETCH_TIMEOUT_MS ?? 20000));

  let response: Response;
  try {
    response = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": USER_AGENT,
        "Accept-Language": "en-US,en;q=0.9",
        Accept: "text/html,application/xhtml+xml"
      }
    });
  } catch (error) {
    const cause = error instanceof Error && "cause" in error ? (error.cause as { message?: string } | undefined) : undefined;
    const detail = cause?.message || (error instanceof Error ? error.message : String(error));
    throw new Error(`Google Shopping request failed: ${detail}. If this network cannot reach Google, use SCRAPER_PROVIDER=serpapi.`);
  } finally {
    clearTimeout(timeout);
  }

  const body = await response.text();
  if (!response.ok) {
    throw new Error(`Google Shopping HTTP ${response.status}: ${body.slice(0, 180)}`);
  }
  if (/Our systems have detected unusual traffic|detected unusual traffic|sorry\/index/i.test(body)) {
    throw new Error("Google returned an anti-bot verification page. Use SCRAPER_PROVIDER=serpapi or retry later.");
  }
  return body;
}

export const googleHtmlScraper: Scraper = {
  provider: "google-html",
  async scrape(request: ScrapeRequest): Promise<ScrapeResult> {
    const items: ScrapedProduct[] = [];
    const seenProducts = new Set<string>();
    const seenCandidates = new Set<string>();
    let rawCount = 0;
    let adsSkipped = 0;
    const allPages = isAllPagesRequest(request.pages);
    const pageLimit = pageLimitForRequest(request.pages);
    const pageSize = googleShoppingPageSize();
    let start = 0;

    for (let page = 0; page < pageLimit; page += 1) {
      const body = await fetchGoogleShoppingPage(buildShoppingUrl(request.query, start));
      const parsed = parseGoogleShoppingHtml(body, "google-udm28-html");
      rawCount += parsed.rawCount;
      adsSkipped += parsed.adsSkipped;
      const candidateAdded = countNewProducts(parsed.items, seenCandidates);
      const filteredItems = filterDiamondRingProducts(parsed.items);
      appendUniqueProducts(items, filteredItems, seenProducts);
      if (allPages && page > 0 && (parsed.rawCount === 0 || candidateAdded === 0)) break;
      start += Math.max(parsed.rawCount - parsed.adsSkipped, pageSize);
    }

    return {
      provider: this.provider,
      items,
      adsSkipped,
      rawCount
    };
  }
};

export function parseGoogleShoppingHtml(body: string, source = "google-udm28-html") {
  const $ = cheerio.load(body);
  const anchors = collectProductAnchors($);
  const items: ScrapedProduct[] = [];
  let adsSkipped = 0;
  const seen = new Set<string>();
  const seenAds = new Set<string>();

  anchors.forEach(({ anchor, isSponsoredSection }) => {
    const href = resolveGoogleHref($(anchor).attr("href"));
    if (!href) return;
    if (isFilterHref(href)) return;

    const card = findProductCard($, $(anchor));
    if (isSponsoredSection || looksLikeAd(normalizeSpace(card.text()), href)) {
      if (!seenAds.has(href)) {
        seenAds.add(href);
        adsSkipped += 1;
      }
      return;
    }

    if (seen.has(href)) return;
    seen.add(href);

    const product = extractProduct($, anchor, items.length + 1, source);
    if (product) items.push(product);
  });

  return {
    items,
    adsSkipped,
    rawCount: anchors.length
  };
}
