import cors from "cors";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { getProxyInfo } from "./proxy";
import {
  createBrand,
  createCategory,
  createDatabaseBackupFile,
  createSerpApiKey,
  db,
  deleteBrand,
  deleteCategory,
  deleteRun,
  deleteSerpApiKey,
  exportProducts,
  finishRun,
  getAnalysisSettings,
  getCategoryMatches,
  getProduct,
  getProductStoreQuery,
  latestProductStorePayload,
  listAnalysis,
  listBrands,
  listCategories,
  listProductCategories,
  listProducts,
  listRuns,
  parseProductCategory,
  restoreDatabaseFromBackupFile,
  saveProductStoreQuery,
  saveScrapedProducts,
  startRun,
  syncEnvSerpApiKeys,
  updateAnalysisSettings,
  updateBrand,
  updateCategory,
  updateSerpApiKey
} from "./db";
import { getScraper } from "./scrapers";
import { parsePrice } from "./scrapers/parsers";
import { normalizeSpace, nullableNumber, nullableString, parsePositiveInt } from "./utils";

const app = express();
const port = Number(process.env.PORT ?? 8787);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const databaseRestoreUpload = express.raw({
  type: ["application/octet-stream", "application/x-sqlite3", "application/vnd.sqlite3", "application/x-sqlite"],
  limit: process.env.DATABASE_RESTORE_LIMIT ?? "2gb"
});

app.use(cors());
app.use(express.json({ limit: "2mb" }));

function sendError(response: express.Response, error: unknown, status = 400) {
  const message = error instanceof Error ? error.message : String(error);
  response.status(status).json({ error: message });
}

function configuredSerpApiKeys() {
  const envKeys = [
    ...(process.env.SERPAPI_KEYS ?? "").split(/[,;\s]+/),
    process.env.SERPAPI_KEY ?? ""
  ]
    .map((key) => key.trim())
    .filter(Boolean)
    .filter((key, index, all) => all.indexOf(key) === index);

  return syncEnvSerpApiKeys(envKeys);
}

function uniqueValues(values: Array<string | undefined | null>) {
  return values
    .map((value) => String(value ?? "").trim())
    .filter(Boolean)
    .filter((value, index, all) => all.indexOf(value) === index);
}

function isSerpApiKeyFallbackError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /run out|exhaust|quota|credit|credits|limit|limited|insufficient|invalid api key|api key|unauthorized|forbidden/i.test(message);
}

function parseJsonObject(value: unknown) {
  if (!value || typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function regionConfig(region: "US" | "AU") {
  return region === "AU"
    ? { gl: "au", hl: "en", googleDomain: "google.com.au", currency: "AUD" }
    : { gl: "us", hl: "en", googleDomain: "google.com", currency: "USD" };
}

function buildImmersiveStoresUrl(input: {
  sourcePayload: string | null;
  googleShoppingLink?: string | null;
  region: "US" | "AU";
  location: string;
  apiKey: string;
}) {
  const payload = parseJsonObject(input.sourcePayload);
  const item = payload?.item && typeof payload.item === "object" ? payload.item as Record<string, unknown> : {};
  const existingUrl = nullableString(item.serpapi_immersive_product_api);
  const pageToken = nullableString(item.immersive_product_page_token);
  const config = regionConfig(input.region);
  const url = existingUrl ? new URL(existingUrl) : new URL("https://serpapi.com/search.json");

  url.searchParams.set("engine", "google_immersive_product");
  if (pageToken && !url.searchParams.has("page_token")) url.searchParams.set("page_token", pageToken);
  url.searchParams.set("api_key", input.apiKey);
  url.searchParams.set("gl", config.gl);
  url.searchParams.set("hl", config.hl);
  url.searchParams.set("google_domain", config.googleDomain);
  url.searchParams.set("location", input.location);
  url.searchParams.set("more_stores", "true");

  if (!url.searchParams.has("page_token")) {
    throw new Error("这个商品没有可用的附近门店查询入口，需要重新抓取商品列表后再试");
  }

  return url;
}

function textValue(item: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = nullableString(item[key]);
    if (value) return value;
  }
  return null;
}

function numberValue(item: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = nullableNumber(item[key]);
    if (value !== null) return value;
  }
  return null;
}

function parseReviewCountValue(value: unknown) {
  const text = nullableString(value);
  if (!text) return null;
  const match = text.match(/([0-9][0-9,.]*)(K|M)?/i);
  if (!match) return null;
  const base = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(base)) return null;
  const suffix = match[2]?.toUpperCase();
  return Math.round(base * (suffix === "M" ? 1_000_000 : suffix === "K" ? 1_000 : 1));
}

function storeArraysFromJson(json: Record<string, unknown>) {
  const arrays = [
    json.stores_results,
    json.store_results,
    json.nearby_results,
    json.local_results
  ];
  const productResults = json.product_results && typeof json.product_results === "object"
    ? json.product_results as Record<string, unknown>
    : {};
  arrays.push(productResults.stores, productResults.nearby_stores, productResults.sellers);
  const sellersResults = json.sellers_results && typeof json.sellers_results === "object"
    ? json.sellers_results as Record<string, unknown>
    : {};
  arrays.push(sellersResults.stores, sellersResults.online_sellers, sellersResults.local_sellers);
  return arrays
    .filter((value): value is unknown[] => Array.isArray(value))
    .flat()
    .filter((value): value is Record<string, unknown> => Boolean(value) && typeof value === "object");
}

function parseStoreResults(json: Record<string, unknown>, region: "US" | "AU") {
  const currency = regionConfig(region).currency;
  return storeArraysFromJson(json)
    .map((item, index) => {
      const name = textValue(item, ["name", "title", "store", "seller", "source"]);
      if (!name) return null;
      const detailSource = Array.isArray(item.details_and_offers) ? item.details_and_offers : item.details;
      const details = Array.isArray(detailSource) ? detailSource.map((value) => normalizeSpace(value)).filter(Boolean) : [];
      return {
        position: numberValue(item, ["position"]) ?? index + 1,
        name,
        title: textValue(item, ["title", "product_title"]),
        address: textValue(item, ["address", "store_address"]),
        distance: textValue(item, ["distance"]),
        phone: textValue(item, ["phone", "store_phone"]),
        hours: textValue(item, ["hours", "store_hours"]),
        link: textValue(item, ["link", "directions_link", "website"]),
        logo: textValue(item, ["logo", "thumbnail", "image"]),
        price: numberValue(item, ["extracted_price", "price_value"]) ?? parsePrice(item.price),
        currency,
        originalPrice: numberValue(item, ["extracted_original_price", "extracted_old_price"]) ?? parsePrice(item.original_price),
        rating: numberValue(item, ["rating"]),
        reviewCount: numberValue(item, ["reviews", "review_count"]) ?? parseReviewCountValue(item.reviews),
        availability: textValue(item, ["availability", "stock", "pickup", "in_store"]) ?? (details.join(" · ") || null),
        shipping: textValue(item, ["shipping", "delivery"]),
        total: numberValue(item, ["extracted_total", "total"]),
        sourcePayload: item
      };
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
}

const KEYWORD_ONLY_RUN_BRAND = "关键词直搜";

async function executeScrapeRun(input: {
  brand?: { id: number; name: string } | null;
  productCategory?: string;
  query: string;
  pages: number;
  region: "US" | "AU";
  serpApiKey?: string;
  serpApiKeys?: string[];
}) {
  const scraper = getScraper();
  const runBrandName = input.brand?.name ?? KEYWORD_ONLY_RUN_BRAND;
  const runId = startRun({
    brandId: input.brand?.id ?? null,
    productCategory: input.productCategory,
    provider: scraper.provider,
    query: input.query,
    pages: input.pages,
    region: input.region
  });

  try {
    const envKeys = configuredSerpApiKeys().map((item) => item.key);
    const keyCandidates = uniqueValues([input.serpApiKey, ...(input.serpApiKeys ?? []), ...envKeys]);
    const attempts = keyCandidates.length ? keyCandidates : [""];
    let result: Awaited<ReturnType<typeof scraper.scrape>> | null = null;
    let lastError: unknown = null;

    for (let index = 0; index < attempts.length; index += 1) {
      const serpApiKey = attempts[index];
      try {
        result = await scraper.scrape({
          query: input.query,
          brandName: runBrandName,
          pages: input.pages,
          region: input.region,
          serpApiKey
        });
        break;
      } catch (error) {
        lastError = error;
        if (index >= attempts.length - 1 || !isSerpApiKeyFallbackError(error)) throw error;
      }
    }

    if (!result) throw lastError ?? new Error("SerpApi 抓取失败");
    const saved = saveScrapedProducts(runId, runBrandName, result.items, { autoCreateBrands: !input.brand });
    finishRun(runId, {
      status: "completed",
      rawCount: result.rawCount,
      uniqueCandidateCount: result.uniqueCandidateCount,
      totalFound: result.items.length,
      totalSaved: saved,
      adsSkipped: result.adsSkipped
    });

    return {
      runId,
      provider: result.provider,
      rawCount: result.rawCount,
      totalFound: result.items.length,
      totalSaved: saved,
      adsSkipped: result.adsSkipped
    };
  } catch (error) {
    finishRun(runId, {
      status: "failed",
      error: error instanceof Error ? error.message : String(error)
    });
    throw error;
  }
}

app.get("/api/health", (_request, response) => {
  response.json({
    ok: true,
    provider: getScraper().provider,
    database: db.name,
    proxy: getProxyInfo()
  });
});

app.get("/api/serpapi-keys", (_request, response) => {
  response.json(configuredSerpApiKeys());
});

app.post("/api/serpapi-keys", (request, response) => {
  try {
    const input = z
      .object({
        key: z.string().trim().min(1),
        note: z.string().trim().max(120).optional()
      })
      .parse(request.body);
    response.status(201).json(createSerpApiKey(input));
  } catch (error) {
    sendError(response, error);
  }
});

app.put("/api/serpapi-keys/:id", (request, response) => {
  try {
    const id = z.coerce.number().int().positive().parse(request.params.id);
    const input = z
      .object({
        note: z.string().trim().max(120)
      })
      .parse(request.body);
    response.json(updateSerpApiKey(id, input));
  } catch (error) {
    sendError(response, error);
  }
});

app.delete("/api/serpapi-keys/:id", (request, response) => {
  try {
    const id = z.coerce.number().int().positive().parse(request.params.id);
    response.json(deleteSerpApiKey(id));
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/brands", (_request, response) => {
  response.json(listBrands());
});

app.get("/api/product-categories", (_request, response) => {
  response.json(listProductCategories());
});

app.post("/api/brands", (request, response) => {
  try {
    const input = z
      .object({
        name: z.string().min(1),
        query: z.string().optional(),
        brandGroup: z.enum(["blue", "plain"]).optional()
      })
      .parse(request.body);
    response.status(201).json(createBrand(input));
  } catch (error) {
    sendError(response, error);
  }
});

app.put("/api/brands/:id", (request, response) => {
  try {
    const brandId = z.coerce.number().int().positive().parse(request.params.id);
    const input = z
      .object({
        name: z.string().min(1),
        query: z.string().optional(),
        brandGroup: z.enum(["blue", "plain"]).optional()
      })
      .parse(request.body);
    response.json(updateBrand(brandId, input));
  } catch (error) {
    sendError(response, error);
  }
});

app.delete("/api/brands/:id", (request, response) => {
  try {
    const brandId = z.coerce.number().int().positive().parse(request.params.id);
    response.json(deleteBrand(brandId));
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/categories", (request, response) => {
  response.json(listCategories(request.query));
});

app.post("/api/categories", (request, response) => {
  try {
    const input = z
      .object({
        productCategory: z.string().trim().optional(),
        name: z.string().min(1),
        semrushVolume: z.coerce.number().nonnegative(),
        synonyms: z.union([z.string(), z.array(z.string())]).optional(),
        negativeTerms: z.union([z.string(), z.array(z.string())]).optional(),
        keywordGroup: z.enum(["blue", "plain"]).optional()
      })
      .parse(request.body);
    response.status(201).json(createCategory(input));
  } catch (error) {
    sendError(response, error);
  }
});

app.put("/api/categories/:id", (request, response) => {
  try {
    const categoryId = z.coerce.number().int().positive().parse(request.params.id);
    const input = z
      .object({
        productCategory: z.string().trim().optional(),
        name: z.string().min(1),
        semrushVolume: z.coerce.number().nonnegative(),
        synonyms: z.union([z.string(), z.array(z.string())]).optional(),
        negativeTerms: z.union([z.string(), z.array(z.string())]).optional(),
        keywordGroup: z.enum(["blue", "plain"]).optional()
      })
      .parse(request.body);
    response.json(updateCategory(categoryId, input));
  } catch (error) {
    sendError(response, error);
  }
});

app.delete("/api/categories/:id", (request, response) => {
  try {
    const categoryId = z.coerce.number().int().positive().parse(request.params.id);
    response.json(deleteCategory(categoryId));
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/runs", (request, response) => {
  response.json(listRuns(request.query));
});

app.delete("/api/runs/:id", (request, response) => {
  try {
    const runId = z.coerce.number().int().positive().parse(request.params.id);
    response.json(deleteRun(runId));
  } catch (error) {
    sendError(response, error);
  }
});

app.post("/api/runs/:id/retry", async (request, response) => {
  try {
    const runId = z.coerce.number().int().positive().parse(request.params.id);
    const input = z
      .object({
        serpApiKey: z.string().trim().optional(),
        serpApiKeys: z.array(z.string().trim()).optional()
      })
      .parse(request.body ?? {});
    const run = db
      .prepare(
        `
        SELECT crawl_runs.*, COALESCE(brands.name, '关键词直搜') AS brand_name
        FROM crawl_runs
        LEFT JOIN brands ON brands.id = crawl_runs.brand_id
        WHERE crawl_runs.id = ?
        `
      )
      .get(runId) as
      | {
          brand_id: number | null;
          product_category: string;
          brand_name: string;
          query: string;
          pages: number;
          region: string;
          status: string;
        }
      | undefined;
    if (!run) throw new Error("抓取记录不存在");
    if (run.status !== "failed") throw new Error("只有失败的抓取记录可以重新抓取");
    const region = run.region === "AU" ? "AU" : "US";
    response.json(await executeScrapeRun({
      brand: run.brand_id ? { id: run.brand_id, name: run.brand_name } : null,
      productCategory: run.product_category,
      query: run.query,
      pages: run.pages,
      region,
      serpApiKey: input.serpApiKey,
      serpApiKeys: input.serpApiKeys
    }));
  } catch (error) {
    sendError(response, error);
  }
});

app.post("/api/crawl", async (request, response) => {
  const schema = z.object({
    brandId: z.coerce.number().int().positive().optional(),
    productCategory: z.string().trim().optional(),
    pages: z.coerce.number().int().min(0).max(100).default(0),
    keyword: z.string().trim().max(160).optional(),
    query: z.string().trim().max(220).optional(),
    region: z.enum(["US", "AU"]).default("US"),
    serpApiKey: z.string().trim().optional(),
    serpApiKeys: z.array(z.string().trim()).optional()
  });

  try {
    const input = schema.parse(request.body);
    const productCategory = parseProductCategory(input.productCategory) ?? "engagement_ring";
    const brand = input.brandId
      ? (db.prepare("SELECT * FROM brands WHERE id = ?").get(input.brandId) as
          | { id: number; name: string; query: string }
          | undefined)
      : null;
    if (input.brandId && !brand) throw new Error("品牌不存在");

    const brandQuery = brand?.query?.trim() || brand?.name || "";
    const keyword = input.keyword?.trim() || "diamond rings";
    const searchQuery = normalizeSpace(input.query || (brand ? `${keyword} ${brandQuery}` : keyword));
    if (!searchQuery) throw new Error("搜索词不能为空");
    response.json(await executeScrapeRun({
      brand,
      productCategory,
      query: searchQuery,
      pages: input.pages,
      region: input.region,
      serpApiKey: input.serpApiKey,
      serpApiKeys: input.serpApiKeys
    }));
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/products", (request, response) => {
  response.json(listProducts(request.query));
});

app.get("/api/products/export", (request, response) => {
  try {
    const payload = exportProducts(request.query);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("Content-Disposition", `attachment; filename="google-shopping-products-${stamp}.json"`);
    response.json(payload);
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/database/backup", async (_request, response) => {
  let backup: Awaited<ReturnType<typeof createDatabaseBackupFile>> | null = null;
  try {
    backup = await createDatabaseBackupFile();
    response.download(backup.filePath, backup.filename, (error) => {
      if (backup) fs.rmSync(backup.cleanupDir, { recursive: true, force: true });
      if (error && !response.headersSent) sendError(response, error);
    });
  } catch (error) {
    if (backup) fs.rmSync(backup.cleanupDir, { recursive: true, force: true });
    sendError(response, error);
  }
});

app.post("/api/database/restore", databaseRestoreUpload, async (request, response) => {
  const payload = request.body;
  if (!Buffer.isBuffer(payload) || payload.length === 0) {
    sendError(response, new Error("请选择一个 SQLite 备份文件"));
    return;
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "googleshopping-restore-"));
  const uploadPath = path.join(tempDir, "restore.sqlite");
  try {
    fs.writeFileSync(uploadPath, payload);
    const result = await restoreDatabaseFromBackupFile(uploadPath);
    response.json(result);
  } catch (error) {
    sendError(response, error);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

app.get("/api/products/:id", (request, response) => {
  const product = getProduct(Number(request.params.id), request.query);
  if (!product) {
    response.status(404).json({ error: "商品不存在" });
    return;
  }
  response.json(product);
});

app.get("/api/products/:id/stores", (request, response) => {
  try {
    const productId = z.coerce.number().int().positive().parse(request.params.id);
    const input = z
      .object({
        region: z.enum(["US", "AU"]).default("US"),
        location: z.string().trim().optional()
      })
      .parse(request.query);
    const result = getProductStoreQuery(productId, input);
    if (!result) {
      response.status(404).json({ error: "商品不存在" });
      return;
    }
    response.json(result);
  } catch (error) {
    sendError(response, error);
  }
});

app.post("/api/products/:id/stores", async (request, response) => {
  try {
    const productId = z.coerce.number().int().positive().parse(request.params.id);
    const input = z
      .object({
        region: z.enum(["US", "AU"]).default("US"),
        location: z.string().trim().min(1).max(160),
        serpApiKey: z.string().trim().optional(),
        serpApiKeys: z.array(z.string().trim()).optional()
      })
      .parse(request.body);

    const payload = latestProductStorePayload(productId, input.region);
    if (!payload) throw new Error("这个商品在当前国家还没有可用的商品快照");

    const envKeys = configuredSerpApiKeys().map((item) => item.key);
    const keyCandidates = uniqueValues([input.serpApiKey, ...(input.serpApiKeys ?? []), ...envKeys]);
    const attempts = keyCandidates.length ? keyCandidates : [undefined];
    let lastError: unknown = null;

    for (let index = 0; index < attempts.length; index += 1) {
      const serpApiKey = attempts[index];
      if (!serpApiKey) throw new Error("SERPAPI_KEY is required to query nearby stores");
      try {
        const url = buildImmersiveStoresUrl({
          sourcePayload: payload.source_payload,
          googleShoppingLink: payload.google_shopping_link ?? payload.product_google_link,
          region: input.region,
          location: input.location,
          apiKey: serpApiKey
        });
        const apiResponse = await fetch(url);
        const json = (await apiResponse.json()) as Record<string, unknown>;
        if (!apiResponse.ok || json.error) {
          throw new Error(String(json.error ?? `SerpAPI HTTP ${apiResponse.status}`));
        }
        const stores = parseStoreResults(json, input.region);
        const safeUrl = new URL(url);
        safeUrl.searchParams.delete("api_key");
        const result = saveProductStoreQuery({
          productId,
          region: input.region,
          location: input.location,
          provider: "serpapi",
          sourceUrl: safeUrl.toString(),
          sourcePayload: json,
          stores
        });
        response.json(result);
        return;
      } catch (error) {
        lastError = error;
        if (index >= attempts.length - 1 || !isSerpApiKeyFallbackError(error)) throw error;
      }
    }

    throw lastError ?? new Error("门店查询失败");
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/analysis-settings", (_request, response) => {
  response.json(getAnalysisSettings());
});

app.put("/api/analysis-settings", (request, response) => {
  try {
    const input = z
      .object({
        priceMin: z.coerce.number().nonnegative(),
        priceMax: z.coerce.number().positive()
      })
      .parse(request.body);
    response.json(updateAnalysisSettings(input));
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/analysis", (request, response) => {
  response.json(listAnalysis(request.query));
});

app.get("/api/analysis/:id/matches", (request, response) => {
  const result = getCategoryMatches(Number(request.params.id), {
    ...request.query,
    page: parsePositiveInt(request.query.page, 1),
    pageSize: parsePositiveInt(request.query.pageSize, 40, 200)
  });
  if (!result) {
    response.status(404).json({ error: "类目不存在" });
    return;
  }
  response.json(result);
});

const distDir = path.resolve(rootDir, "dist");
if (process.env.NODE_ENV === "production") {
  app.use(express.static(distDir));
  app.get("*", (_request, response) => {
    response.sendFile(path.join(distDir, "index.html"));
  });
}

app.listen(port, () => {
  console.log(`API listening on http://localhost:${port}`);
});
