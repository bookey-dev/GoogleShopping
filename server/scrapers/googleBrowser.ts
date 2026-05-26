import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright-core";
import { getProxyUrl } from "../proxy";
import { parseDiscount, parsePrice, parseProductIdsFromUrl, parseRating, parseReviewCount } from "./parsers";
import { buildShoppingUrl, googleShoppingPageSize } from "./googleHtml";
import { filterDiamondRingProducts } from "./diamondRing";
import { appendUniqueProducts, countNewProducts, isAllPagesRequest, pageLimitForRequest } from "./paging";
import type { ScrapedProduct, Scraper, ScrapeRequest, ScrapeResult } from "./types";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../..");
const dataDir = path.resolve(rootDir, "data");
const defaultChromePath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function browserHeadless() {
  const value = String(process.env.GOOGLE_BROWSER_HEADLESS ?? "true").toLowerCase();
  return !["0", "false", "no"].includes(value);
}

function browserProxy(): { server: string; username?: string; password?: string } | undefined {
  const raw = getProxyUrl();
  if (!raw) return undefined;
  const url = new URL(raw);
  const proxy: { server: string; username?: string; password?: string } = {
    server: `${url.protocol}//${url.host}`
  };
  if (url.username) proxy.username = decodeURIComponent(url.username);
  if (url.password) proxy.password = decodeURIComponent(url.password);
  return proxy;
}

async function waitForShoppingContent(page: Page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
  await page
    .waitForFunction(() => {
      const text = document.body.innerText || "";
      const hasProductCard = Array.from(
        document.querySelectorAll<HTMLElement>('div[role="listitem"], .LrTUQ, li, div[role="button"]')
      ).some((element) => {
        const rect = element.getBoundingClientRect();
        const images = Array.from(element.querySelectorAll<HTMLImageElement>("img"));
        const hasProductImage = images.some((image) => {
          const src = image.currentSrc || image.src || image.getAttribute("data-src") || "";
          return !/favicon/i.test(src) && (image.naturalWidth >= 80 || image.naturalHeight >= 80);
        });
        return rect.width >= 90 && rect.height >= 120 && /\$[0-9]/.test(element.innerText || "") && hasProductImage;
      });
      return (
        text.includes("All products") ||
        text.includes("Browse products") ||
        text.includes("Sponsored products") ||
        hasProductCard
      );
    }, { timeout: 35_000 })
    .catch(() => {});
}

async function renderedProductCandidateCount(page: Page) {
  return page.evaluate(() => {
    const normalize = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();
    const visibleEnough = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rect.width >= 90 && rect.height >= 120;
    };
    const isFilterCardText = (text: string) =>
      /Price\s*Under\s*\$|Refine results|Sort by:|Search Results|^\s*(Department|Category|Color|Material|Brand|Price|Product Rating|Genre)\b/i.test(
        text
      );
    const productImageLike = (image: HTMLImageElement) => {
      const src = image.currentSrc || image.src || image.getAttribute("data-src") || "";
      const lower = src.toLowerCase();
      if (!src || lower.includes("favicon") || image.classList.contains("XNo5Ab")) return false;
      const rect = image.getBoundingClientRect();
      const naturalArea = image.naturalWidth * image.naturalHeight;
      const visibleArea = rect.width * rect.height;
      return /\/shopping|\bshopping\?|[?&]q=tbn:|encrypted-tbn|^data:image\//i.test(src) || naturalArea >= 80 * 80 || visibleArea >= 80 * 80;
    };
    const imageBackedCards = () => {
      const cards: HTMLElement[] = [];
      for (const image of Array.from(document.querySelectorAll<HTMLImageElement>("img"))) {
        if (!productImageLike(image)) continue;
        let current = image.parentElement;
        for (let depth = 0; current && depth < 9; depth += 1) {
          const text = current.innerText || "";
          if (/\$[0-9]/.test(text) && !isFilterCardText(text) && ((text.match(/\$[0-9]/g) ?? []).length <= 3)) {
            if (visibleEnough(current)) cards.push(current);
            break;
          }
          current = current.parentElement;
        }
      }
      return cards;
    };
    const candidates = [
      ...Array.from(document.querySelectorAll<HTMLElement>('div[role="listitem"], .LrTUQ, li, div[role="button"], [data-docid]')),
      ...imageBackedCards()
    ]
      .filter((card) => /\$[0-9]/.test(card.innerText || ""))
      .filter(visibleEnough)
      .filter((card) => !isFilterCardText(card.innerText || ""))
      .filter((card) => ((normalize(card.innerText).match(/\$[0-9]/g) ?? []).length <= 3));

    return [...new Set(candidates)].filter((card) => !candidates.some((other) => other !== card && card.contains(other))).length;
  });
}

function numericEnv(name: string, fallback: number, min: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, value);
}

async function scrollShoppingPage(page: Page) {
  const maxScrolls = numericEnv("GOOGLE_BROWSER_MAX_SCROLLS", 80, 8);
  const stableLimit = numericEnv("GOOGLE_BROWSER_STABLE_SCROLLS", 5, 2);
  const scrollDelayMs = numericEnv("GOOGLE_BROWSER_SCROLL_DELAY_MS", 550, 150);
  let stableRounds = 0;
  let previousCount = 0;
  let previousHeight = 0;

  for (let index = 0; index < maxScrolls; index += 1) {
    const beforeCount = await renderedProductCandidateCount(page).catch(() => 0);
    const beforeHeight = await page
      .evaluate(() => document.scrollingElement?.scrollHeight ?? document.body.scrollHeight)
      .catch(() => 0);

    await page.evaluate(() => window.scrollBy(0, Math.max(window.innerHeight * 0.85, 900)));
    await page.waitForTimeout(scrollDelayMs);
    await page.waitForLoadState("networkidle", { timeout: 2_000 }).catch(() => {});

    const after = await page
      .evaluate(() => {
        const scrollElement = document.scrollingElement ?? document.documentElement;
        return {
          height: scrollElement.scrollHeight,
          y: window.scrollY,
          viewport: window.innerHeight
        };
      })
      .catch(() => ({ height: 0, y: 0, viewport: 0 }));
    const afterCount = await renderedProductCandidateCount(page).catch(() => 0);
    const nearBottom = after.y + after.viewport >= after.height - 80;
    const countChanged = afterCount > Math.max(previousCount, beforeCount);
    const heightChanged = after.height > Math.max(previousHeight, beforeHeight);

    if (nearBottom && !countChanged && !heightChanged) {
      stableRounds += 1;
    } else {
      stableRounds = 0;
    }

    previousCount = Math.max(previousCount, beforeCount, afterCount);
    previousHeight = Math.max(previousHeight, beforeHeight, after.height);

    if (nearBottom && stableRounds >= stableLimit) break;
  }
}

function diagnosticsFromPageText(text: string) {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (/If you're having trouble accessing Google Search/i.test(normalized)) {
    return "Google returned a Search Gateway page. Browser rendering did not complete the JS challenge.";
  }
  if (/Our systems have detected unusual traffic|detected unusual traffic|not a robot/i.test(normalized)) {
    return "Google returned an anti-bot verification page.";
  }
  return normalized.slice(0, 220) || "No visible page text.";
}

type RenderedProductRow = {
  title: string;
  text: string;
  priceText: string | null;
  originalPriceText: string | null;
  merchant: string | null;
  productLink: string | null;
  googleShoppingLink: string | null;
  imageUrl: string | null;
  position: number;
};

async function extractRenderedProducts(page: Page) {
  await page.evaluate("globalThis.__name = (fn) => fn");
  const result = await page.evaluate(() => {
    const normalize = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();
    const ownText = (element: Element) =>
      normalize(
        Array.from(element.childNodes)
          .filter((node) => node.nodeType === Node.TEXT_NODE)
          .map((node) => node.textContent ?? "")
          .join(" ")
      );
    const findOwnText = (text: string) =>
      Array.from(document.querySelectorAll("div,span,h1,h2,h3"))
        .find((element) => {
          const directText = ownText(element).toLowerCase();
          const fullText = normalize(element.textContent).toLowerCase();
          const target = text.toLowerCase();
          return directText === target || (fullText === target && fullText.length <= target.length + 8);
        });
    const findAnyHeading = (texts: string[]) => {
      for (const text of texts) {
        const heading = findOwnText(text);
        if (heading) return heading;
      }
      return undefined;
    };
    const visibleEnough = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rect.width >= 90 && rect.height >= 120;
    };
    const isFilterCardText = (text: string) =>
      /Price\s*Under\s*\$|Refine results|Sort by:|Search Results|^\s*(Department|Category|Color|Material|Brand|Price|Product Rating|Genre)\b/i.test(
        text
      );
    const productImageLike = (image: HTMLImageElement) => {
      const src = image.currentSrc || image.src || image.getAttribute("data-src") || "";
      const lower = src.toLowerCase();
      if (!src || lower.includes("favicon") || image.classList.contains("XNo5Ab")) return false;
      const rect = image.getBoundingClientRect();
      const naturalArea = image.naturalWidth * image.naturalHeight;
      const visibleArea = rect.width * rect.height;
      return /\/shopping|\bshopping\?|[?&]q=tbn:|encrypted-tbn|^data:image\//i.test(src) || naturalArea >= 80 * 80 || visibleArea >= 80 * 80;
    };
    const imageBackedCards = (root: ParentNode) => {
      const cards: HTMLElement[] = [];
      for (const image of Array.from(root.querySelectorAll<HTMLImageElement>("img"))) {
        if (!productImageLike(image)) continue;
        let current = image.parentElement;
        for (let depth = 0; current && depth < 9; depth += 1) {
          const text = current.innerText || "";
          if (/\$[0-9]/.test(text) && !isFilterCardText(text) && ((text.match(/\$[0-9]/g) ?? []).length <= 3)) {
            if (visibleEnough(current)) cards.push(current);
            break;
          }
          current = current.parentElement;
        }
      }
      return cards;
    };
    const productCards = (root: ParentNode) => {
      const candidates = [
        ...Array.from(root.querySelectorAll<HTMLElement>('div[role="listitem"], .LrTUQ, li, div[role="button"], [data-docid]')),
        ...imageBackedCards(root)
      ]
        .filter((card) => /\$[0-9]/.test(card.innerText || ""))
        .filter(visibleEnough)
        .filter((card) => !isFilterCardText(card.innerText || ""))
        .filter((card) => ((card.innerText || "").match(/\$[0-9]/g) ?? []).length <= 3);

      return [...new Set(candidates)].filter((card) => !candidates.some((other) => other !== card && card.contains(other)));
    };
    const allProductCards = () => productCards(document);
    const isAfter = (element: Element, reference: Element) =>
      Boolean(reference.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING);
    const isBefore = (element: Element, reference: Element) =>
      Boolean(element.compareDocumentPosition(reference) & Node.DOCUMENT_POSITION_FOLLOWING);
    const cardsBetween = (start: Element | undefined, end?: Element | undefined) => {
      if (!start) return [];
      return allProductCards().filter((card) => isAfter(card, start) && (!end || isBefore(card, end)));
    };
    const sectionContainer = (heading: Element | undefined) => {
      let current = heading?.parentElement;
      for (let depth = 0; current && depth < 10; depth += 1) {
        const listItems = productCards(current);
        if (listItems.length >= 1) return current;
        current = current.parentElement;
      }
      return null;
    };
    const titleFromText = (text: string) => {
      const priceIndex = text.search(/\$[0-9]/);
      const title = normalize(priceIndex > 4 ? text.slice(0, priceIndex) : text);
      if (!title || title.length < 5 || title.length > 220) return null;
      if (/filter|refine results|sort by|free delivery|free shipping/i.test(title)) return null;
      return title;
    };
    const merchantFromLines = (lines: string[], priceIndex: number) => {
      for (let index = priceIndex + 1; index < lines.length; index += 1) {
        const line = normalize(lines[index]);
        if (!line) continue;
        if (/\$\s*[0-9]/.test(line)) continue;
        if (/^\d+%\s*OFF$/i.test(line)) continue;
        if (/^usually\b/i.test(line)) continue;
        if (/^(free|about this result|report a violation|& more|\d+(?:\.\d+)?\(?\d*\)?)$/i.test(line)) continue;
        if (/^\d+(?:\.\d+)?\(\d+\)$/.test(line)) continue;
        return line.replace(/\s+& more$/i, "");
      }
      return null;
    };
    const priceValue = (line: string) => {
      const match = normalize(line).match(/\$\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/);
      if (!match) return null;
      const value = Number(match[1].replace(/,/g, ""));
      return Number.isFinite(value) ? value : null;
    };
    const productLinkFromCard = (card: Element) => {
      const links = Array.from(card.querySelectorAll<HTMLAnchorElement>("a[href]"));
      const direct = links.find((link) => {
        try {
          const url = new URL(link.href);
          return !url.hostname.endsWith("google.com") && !url.href.includes("/aclk");
        } catch {
          return false;
        }
      });
      return direct?.href || null;
    };
    const imageUrlFromCard = (card: Element, title: string) => {
      const imageScopes: Element[] = [card];
      let imageScopeParent = card.parentElement;
      for (let depth = 0; imageScopeParent && depth < 4; depth += 1) {
        const scopeText = normalize(imageScopeParent.innerText);
        const cardText = normalize((card as HTMLElement).innerText);
        if (scopeText.includes(cardText) && (scopeText.match(/\$[0-9]/g) ?? []).length <= 3) {
          imageScopes.push(imageScopeParent);
        }
        imageScopeParent = imageScopeParent.parentElement;
      }

      const seenImages = new Set<string>();
      const toCandidate = (image: HTMLImageElement, bonus = 0) => {
        const src = image.currentSrc || image.src || image.getAttribute("data-src") || "";
        const rect = image.getBoundingClientRect();
        const lower = src.toLowerCase();
        const naturalArea = image.naturalWidth * image.naturalHeight;
        const visibleArea = rect.width * rect.height;
        const isFavicon = lower.includes("favicon") || image.classList.contains("XNo5Ab");
        const isHttp = /^https?:\/\//i.test(src);
        const isDataImage = /^data:image\//i.test(src);
        const isShoppingThumb = isHttp && /\/shopping|\bshopping\?|[?&]q=tbn:|encrypted-tbn/i.test(src);
        const isVisibleProduct = visibleArea >= 80 * 80 && naturalArea >= 80 * 80;
        return {
          src,
          alt: image.alt || "",
          isFavicon,
          isHttp,
          isDataImage,
          isShoppingThumb,
          isVisibleProduct,
          score:
            bonus +
            (isShoppingThumb ? 2_000_000 : 0) +
            (isHttp ? 1_000_000 : 0) +
            (isDataImage ? 100_000 : 0) +
            (/product image/i.test(image.alt || "") ? 500_000 : 0) +
            naturalArea +
            visibleArea
        };
      };
      const titleLower = normalize(title).toLowerCase();
      const matchingHiddenImages = Array.from(document.querySelectorAll<HTMLImageElement>("img")).filter((image) => {
        const src = image.currentSrc || image.src || image.getAttribute("data-src") || "";
        if (!/^https?:\/\//i.test(src) || !/\/shopping|\bshopping\?|[?&]q=tbn:|encrypted-tbn/i.test(src) || /favicon/i.test(src)) {
          return false;
        }
        let current = image.parentElement;
        for (let depth = 0; current && depth < 9; depth += 1) {
          if (normalize(current.innerText).toLowerCase().includes(titleLower)) return true;
          current = current.parentElement;
        }
        return false;
      });
      const candidates = [
        ...imageScopes
        .flatMap((scope) => Array.from(scope.querySelectorAll<HTMLImageElement>("img")))
          .map((image) => toCandidate(image)),
        ...matchingHiddenImages.map((image) => toCandidate(image, 3_000_000))
      ]
        .filter((image) => {
          if (!image.src || image.isFavicon || seenImages.has(image.src)) return false;
          seenImages.add(image.src);
          return true;
        })
        .filter((image) => image.isShoppingThumb || image.isVisibleProduct);

      candidates.sort((left, right) => right.score - left.score);
      return candidates[0]?.src || null;
    };

    const organicHeading = findAnyHeading(["All products", "Browse products"]);
    const sponsoredHeading = findOwnText("Sponsored products");
    const organicContainer = sectionContainer(organicHeading);
    const sponsoredContainer = sectionContainer(sponsoredHeading);
    let sponsoredCards = sponsoredHeading ? cardsBetween(sponsoredHeading, organicHeading) : [];
    if (sponsoredCards.length === 0 && sponsoredContainer) sponsoredCards = productCards(sponsoredContainer);

    let organicCards = organicHeading ? cardsBetween(organicHeading) : [];
    if (organicCards.length === 0 && organicContainer) organicCards = productCards(organicContainer);
    if (organicCards.length === 0 && /All products|Browse products/i.test(document.body.innerText || "")) {
      const adCards = new Set(sponsoredCards);
      organicCards = allProductCards().filter((card) => !adCards.has(card));
    }

    const rows: RenderedProductRow[] = [];
    const adsSkipped = sponsoredCards.length;

    for (const card of organicCards) {
      const text = card.innerText || "";
      const lines = text.split("\n").map(normalize).filter(Boolean);
      const priceLines = lines
        .map((line, index) => ({ line, index, value: priceValue(line) }))
        .filter((item): item is { line: string; index: number; value: number } => item.value !== null);
      const priceIndex = priceLines[0]?.index ?? -1;
      const priceText = priceLines[0]?.line ?? null;
      const originalPriceText =
        priceLines.find((item) => priceLines[0] && item.value > priceLines[0].value)?.line ?? null;
      const title =
        normalize(card.querySelector(".gkQHve")?.textContent) ||
        titleFromText(lines.slice(0, Math.max(1, priceIndex)).join(" ")) ||
        titleFromText(text);
      if (!title || !priceText) continue;

      rows.push({
        title,
        text: normalize(text),
        priceText,
        originalPriceText,
        merchant: merchantFromLines(lines, priceIndex),
        productLink: productLinkFromCard(card),
        googleShoppingLink: location.href,
        imageUrl: imageUrlFromCard(card, title),
        position: rows.length + 1
      });
    }

    return {
      rows,
      rawCount: organicCards.length + sponsoredCards.length,
      adsSkipped,
      hasOrganicProducts: Boolean(organicHeading),
      organicSectionTitle: organicHeading ? ownText(organicHeading) : null,
      pageText: normalize(document.body.innerText).slice(0, 300)
    };
  });

  const seen = new Set<string>();
  const items: ScrapedProduct[] = [];
  for (const row of result.rows) {
    const price = parsePrice(row.priceText);
    const originalPrice = parsePrice(row.originalPriceText);
    const ids = parseProductIdsFromUrl(row.productLink ?? row.googleShoppingLink);
    const discount = parseDiscount(price, originalPrice);
    const key = [row.title, row.priceText, row.merchant].join("|").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      title: row.title,
      price,
      currency: price ? "USD" : null,
      originalPrice,
      discountAmount: discount.discountAmount,
      discountPercent: discount.discountPercent,
      rating: parseRating(row.text),
      reviewCount: parseReviewCount(row.text),
      sku: ids.sku,
      googleProductId: ids.googleProductId,
      offerId: ids.offerId,
      merchant: row.merchant,
      productLink: row.productLink,
      googleShoppingLink: row.googleShoppingLink,
      imageUrl: row.imageUrl,
      isAd: false,
      position: row.position,
      raw: {
        source: "google-browser-rendered",
        text: row.text,
        priceText: row.priceText,
        originalPriceText: row.originalPriceText
      }
    });
  }

  return {
    items,
    rawCount: result.rawCount,
    adsSkipped: result.adsSkipped,
    hasOrganicProducts: result.hasOrganicProducts,
    organicSectionTitle: result.organicSectionTitle,
    pageText: result.pageText
  };
}

export const googleBrowserScraper: Scraper = {
  provider: "google-browser",
  async scrape(request: ScrapeRequest): Promise<ScrapeResult> {
    fs.mkdirSync(dataDir, { recursive: true });
    const executablePath = process.env.CHROME_PATH || defaultChromePath;
    if (!fs.existsSync(executablePath)) {
      throw new Error(`Chrome executable not found: ${executablePath}. Set CHROME_PATH to your Chrome path.`);
    }

    const userDataDir = process.env.GOOGLE_BROWSER_PROFILE_DIR || path.join(dataDir, "google-browser-profile");
    const context = await chromium.launchPersistentContext(userDataDir, {
      executablePath,
      headless: browserHeadless(),
      proxy: browserProxy(),
      locale: "en-US",
      viewport: { width: 1440, height: 1100 },
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
      args: [
        "--disable-blink-features=AutomationControlled",
        "--disable-dev-shm-usage",
        "--no-first-run",
        "--no-default-browser-check"
      ]
    });

    const items: ScrapedProduct[] = [];
    const seenProducts = new Set<string>();
    const seenCandidates = new Set<string>();
    let rawCount = 0;
    let adsSkipped = 0;
    const allPages = isAllPagesRequest(request.pages);
    const pageLimit = pageLimitForRequest(request.pages);
    const pageSize = googleShoppingPageSize();
    let start = 0;

    try {
      const page = context.pages()[0] ?? (await context.newPage());
      for (let pageIndex = 0; pageIndex < pageLimit; pageIndex += 1) {
        await page.goto(buildShoppingUrl(request.query, start), {
          waitUntil: "domcontentloaded",
          timeout: 60_000
        });
        await waitForShoppingContent(page);
        await scrollShoppingPage(page);

        const parsed = await extractRenderedProducts(page);
        rawCount += parsed.rawCount;
        adsSkipped += parsed.adsSkipped;
        const candidateAdded = countNewProducts(parsed.items, seenCandidates);
        const filteredItems = filterDiamondRingProducts(parsed.items);
        appendUniqueProducts(items, filteredItems, seenProducts);

        if (parsed.rawCount === 0) {
          if (allPages && pageIndex > 0) break;
          const pageText = await page.locator("body").innerText({ timeout: 3000 }).catch(() => "");
          throw new Error(`Browser loaded Google but found no product cards. ${diagnosticsFromPageText(pageText)}`);
        }
        if (allPages && pageIndex > 0 && candidateAdded === 0) break;
        start += Math.max(parsed.rawCount - parsed.adsSkipped, pageSize);
      }
    } finally {
      await context.close();
    }

    return {
      provider: this.provider,
      items,
      adsSkipped,
      rawCount
    };
  }
};
