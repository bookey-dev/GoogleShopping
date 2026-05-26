import { normalizeSpace, nullableString } from "../utils";

export function parsePrice(value: unknown): number | null {
  const text = normalizeSpace(value);
  if (!text) return null;
  const match = text.match(/(?:[A-Z]{1,3})?\$\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i);
  if (!match) return null;
  return Number(match[1].replace(/,/g, ""));
}

export function parseAllPrices(value: unknown): number[] {
  const text = normalizeSpace(value);
  const matches = [...text.matchAll(/(?:[A-Z]{1,3})?\$\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi)];
  return matches
    .map((match) => Number(match[1].replace(/,/g, "")))
    .filter((price) => Number.isFinite(price));
}

export function parseRating(value: unknown): number | null {
  const text = normalizeSpace(value);
  const match =
    text.match(/([0-5](?:\.[0-9])?)\s*(?:out of 5|stars?|星)/i) ||
    text.match(/rating[:\s]+([0-5](?:\.[0-9])?)/i) ||
    text.match(/(?:^|\s)([0-5](?:\.[0-9])?)\s*\([0-9][0-9,.]*(?:K|M)?\)/i);
  if (!match) return null;
  const rating = Number(match[1]);
  return Number.isFinite(rating) ? rating : null;
}

export function parseReviewCount(value: unknown): number | null {
  const text = normalizeSpace(value);
  const match =
    text.match(/([0-9][0-9,.]*)(K|M)?\s*(?:reviews?|ratings?|条评价|评论)/i) ||
    text.match(/\(([0-9][0-9,.]*)(K|M)?\)/i);
  if (!match) return null;
  const base = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(base)) return null;
  const multiplier = match[2]?.toUpperCase() === "M" ? 1_000_000 : match[2]?.toUpperCase() === "K" ? 1_000 : 1;
  return Math.round(base * multiplier);
}

export function parseDiscount(price: number | null, originalPrice: number | null) {
  if (!price || !originalPrice || originalPrice <= price) {
    return { discountAmount: null, discountPercent: null };
  }
  const discountAmount = Number((originalPrice - price).toFixed(2));
  const discountPercent = Math.round((discountAmount / originalPrice) * 100);
  return { discountAmount, discountPercent };
}

export function parseProductIdsFromUrl(rawUrl: unknown) {
  const value = nullableString(rawUrl);
  const result: {
    googleProductId: string | null;
    offerId: string | null;
    sku: string | null;
    normalizedUrl: string | null;
  } = {
    googleProductId: null,
    offerId: null,
    sku: null,
    normalizedUrl: value
  };

  if (!value) return result;

  try {
    const url = new URL(value, "https://www.google.com");
    result.normalizedUrl = url.toString();

    const productPath = url.pathname.match(/\/shopping\/product\/([^/?#]+)/i);
    if (productPath) result.googleProductId = decodeURIComponent(productPath[1]);

    const productIdParam = url.searchParams.get("product_id") || url.searchParams.get("pid");
    if (productIdParam) result.googleProductId = productIdParam;

    const prds = url.searchParams.get("prds") || "";
    const decodedPrds = decodeURIComponent(prds);
    const pid = decodedPrds.match(/(?:^|[,;])(?:pid|productid|gpcid):([^,;]+)/i);
    const oid = decodedPrds.match(/(?:^|[,;])(?:oid|offer_id|headlineOfferDocid):([^,;]+)/i);
    const sku = decodedPrds.match(/(?:^|[,;])sku:([^,;]+)/i);
    if (pid) result.googleProductId = pid[1];
    if (oid) result.offerId = oid[1];
    if (sku) result.sku = sku[1];
  } catch {
    const productPath = value.match(/\/shopping\/product\/([^/?#]+)/i);
    const pid = value.match(/(?:pid|product_id|productid|gpcid)[:=]([^,&;]+)/i);
    const oid = value.match(/(?:oid|offer_id|headlineOfferDocid)[:=]([^,&;]+)/i);
    if (productPath) result.googleProductId = productPath[1];
    if (pid) result.googleProductId = pid[1];
    if (oid) result.offerId = oid[1];
  }

  return result;
}

export function looksLikeAd(text: string, href?: string | null) {
  const lowerText = text.toLowerCase();
  const lowerHref = String(href ?? "").toLowerCase();
  return (
    lowerText.includes("sponsored") ||
    lowerText.includes("广告") ||
    lowerHref.includes("/aclk") ||
    lowerHref.includes("adurl=") ||
    lowerHref.includes("ved=2ah") && lowerHref.includes("adurl")
  );
}
