export type ProductCategoryKey = "engagement_ring" | "wedding_ring_women" | "wedding_ring_men" | "bridal_set";

export type ProductCategoryOption = {
  value: ProductCategoryKey;
  label: string;
  queryTerm: string;
  matchTerms: string[];
  excludedTerms?: string[];
  extraBrandQueryTerms?: string[];
};

export type Brand = {
  id: number;
  name: string;
  query: string;
  brand_group?: "blue" | "plain";
  brandGroup?: "blue" | "plain";
  sort_order: number;
  active: number;
  created_at: string;
  product_count?: number;
  productCount?: number;
};

export type Category = {
  id: number;
  product_category?: ProductCategoryKey;
  productCategory?: ProductCategoryKey;
  name: string;
  semrush_volume?: number;
  semrushVolume?: number;
  synonyms: string[];
  negative_terms?: string[];
  negativeTerms?: string[];
  keyword_group?: "blue" | "plain";
  keywordGroup?: "blue" | "plain";
  active: number;
  created_at: string;
};

export type Product = {
  id: number;
  stable_key: string;
  google_product_id: string | null;
  offer_id: string | null;
  sku: string | null;
  product_code: string | null;
  brand: string;
  title: string;
  merchant: string | null;
  product_link: string | null;
  google_shopping_link: string | null;
  image_url: string | null;
  first_seen_at: string;
  last_seen_at: string;
  price: number | null;
  currency: string | null;
  original_price: number | null;
  discount_amount: number | null;
  discount_percent: number | null;
  rating: number | null;
  review_count: number | null;
  latest_region: string | null;
  latest_product_category?: ProductCategoryKey | null;
  latest_captured_at: string | null;
};

export type ProductSnapshot = {
  id: number;
  product_id: number;
  run_id: number;
  captured_at: string;
  title: string;
  price: number | null;
  currency: string | null;
  original_price: number | null;
  discount_percent: number | null;
  rating: number | null;
  review_count: number | null;
  merchant: string | null;
  product_link: string | null;
  google_shopping_link: string | null;
  image_url: string | null;
  source_payload: string | null;
  provider: string;
  query: string;
  region: string;
  product_category?: ProductCategoryKey;
  productCategory?: ProductCategoryKey;
};

export type ProductListResponse = {
  rows: Product[];
  total: number;
  page: number;
  pageSize: number;
};

export type ProductExportResponse = {
  exportedAt: string;
  total: number;
  rows: Product[];
};

export type DatabaseRestoreResponse = {
  restored: true;
  source: {
    counts: Record<string, number>;
    sizeBytes: number;
  };
  current: {
    counts: Record<string, number>;
  };
  preRestoreBackup: {
    filePath: string;
    filename: string;
  };
};

export type ProductDetailResponse = {
  product: Product;
  snapshots: ProductSnapshot[];
};

export type ProductStoreQuery = {
  id: number;
  product_id: number;
  region: string;
  location: string;
  normalized_location: string;
  provider: string;
  source_url: string | null;
  source_payload: string | null;
  status: string;
  store_count: number;
  error: string | null;
  requested_at: string;
};

export type ProductStoreResult = {
  id: number;
  query_id: number;
  position: number;
  name: string;
  title: string | null;
  address: string | null;
  distance: string | null;
  phone: string | null;
  hours: string | null;
  link: string | null;
  logo: string | null;
  price: number | null;
  currency: string | null;
  original_price: number | null;
  rating: number | null;
  review_count: number | null;
  availability: string | null;
  shipping: string | null;
  total: number | null;
  source_payload: string | null;
};

export type ProductStoreResponse = {
  query: ProductStoreQuery | null;
  stores: ProductStoreResult[];
};

export type CrawlRun = {
  id: number;
  brand_id: number | null;
  brand_name: string;
  product_category?: ProductCategoryKey;
  productCategory?: ProductCategoryKey;
  provider: string;
  region: string;
  query: string;
  pages: number;
  status: "running" | "completed" | "failed";
  started_at: string;
  finished_at: string | null;
  raw_count: number;
  unique_candidate_count: number;
  total_found: number;
  total_saved: number;
  ads_skipped: number;
  error: string | null;
};

export type RunListResponse = {
  rows: CrawlRun[];
  total: number;
  page: number;
  pageSize: number;
};

export type SerpApiKeyOption = {
  id: string;
  key: string;
  note: string;
  source: "env" | "custom";
};

export type AnalysisRow = {
  id: number;
  productCategory?: ProductCategoryKey;
  name: string;
  semrushVolume: number;
  synonyms: string[];
  negativeTerms?: string[];
  matchedCount: number;
  scarcityCoefficient: number | null;
  avgPrice: number | null;
  medianPrice: number | null;
  priceOutlierCount: number;
  terms: string[];
};

export type AnalysisSettings = {
  priceMin: number;
  priceMax: number;
  updatedAt: string;
};

export type MatchResponse = ProductListResponse & {
  category: Category & { terms: string[] };
};

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {})
    },
    ...init
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(payload?.error ?? `HTTP ${response.status}`);
  }
  return payload as T;
}

async function downloadJson(url: string) {
  const response = await fetch(url);
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.error ?? `HTTP ${response.status}`);
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? "google-shopping-products.json";
  return { blob: await response.blob(), filename };
}

async function uploadDatabaseBackup(file: File) {
  const response = await fetch("/api/database/restore", {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Filename": encodeURIComponent(file.name)
    },
    body: file
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(payload?.error ?? `HTTP ${response.status}`);
  }
  return payload as DatabaseRestoreResponse;
}

export function queryString(params: Record<string, unknown>) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (Array.isArray(value)) {
      value.forEach((item) => {
        if (item !== undefined && item !== null && item !== "") {
          search.append(key, String(item));
        }
      });
    } else if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  });
  return search.toString();
}

export const api = {
  serpapiKeys: () => request<SerpApiKeyOption[]>("/api/serpapi-keys"),
  createSerpApiKey: (body: { key: string; note?: string }) =>
    request<SerpApiKeyOption>("/api/serpapi-keys", { method: "POST", body: JSON.stringify(body) }),
  updateSerpApiKey: (id: string, body: { note: string }) =>
    request<SerpApiKeyOption>(`/api/serpapi-keys/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) }),
  deleteSerpApiKey: (id: string) =>
    request<{ id: string; deleted: true }>(`/api/serpapi-keys/${encodeURIComponent(id)}`, { method: "DELETE" }),
  brands: () => request<Brand[]>("/api/brands"),
  productCategories: () => request<ProductCategoryOption[]>("/api/product-categories"),
  createBrand: (body: { name: string; query?: string; brandGroup?: "blue" | "plain" }) =>
    request<Brand>("/api/brands", { method: "POST", body: JSON.stringify(body) }),
  updateBrand: (id: number, body: { name: string; query?: string; brandGroup?: "blue" | "plain" }) =>
    request<Brand>(`/api/brands/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  deleteBrand: (id: number) =>
    request<{ brandId: number; brandName: string; deletedRuns: number; deletedProducts: number; deletedSnapshots: number }>(
      `/api/brands/${id}`,
      { method: "DELETE" }
    ),
  categories: () => request<Category[]>("/api/categories"),
  createCategory: (body: { productCategory?: ProductCategoryKey; name: string; semrushVolume: number; synonyms?: string; negativeTerms?: string; keywordGroup?: "blue" | "plain" }) =>
    request<Category>("/api/categories", { method: "POST", body: JSON.stringify(body) }),
  updateCategory: (id: number, body: { productCategory?: ProductCategoryKey; name: string; semrushVolume: number; synonyms?: string; negativeTerms?: string; keywordGroup?: "blue" | "plain" }) =>
    request<Category>(`/api/categories/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  deleteCategory: (id: number) =>
    request<{ categoryId: number; categoryName: string }>(`/api/categories/${id}`, { method: "DELETE" }),
  runs: (params: Record<string, unknown> = {}) => request<RunListResponse>(`/api/runs?${queryString(params)}`),
  deleteRun: (id: number) =>
    request<{ runId: number; deletedSnapshots: number; deletedProducts: number; updatedProducts: number }>(`/api/runs/${id}`, {
      method: "DELETE"
    }),
  retryRun: (id: number, body: { serpApiKey?: string; serpApiKeys?: string[] }) =>
    request<{
      runId: number;
      provider: string;
      rawCount: number;
      totalFound: number;
      totalSaved: number;
      adsSkipped: number;
    }>(`/api/runs/${id}/retry`, { method: "POST", body: JSON.stringify(body) }),
  crawl: (body: { brandId?: number; productCategory?: ProductCategoryKey; pages: number; region?: "US" | "AU"; keyword?: string; query?: string; serpApiKey?: string; serpApiKeys?: string[] }) =>
    request<{
      runId: number;
      provider: string;
      rawCount: number;
      totalFound: number;
      totalSaved: number;
      adsSkipped: number;
    }>("/api/crawl", { method: "POST", body: JSON.stringify(body) }),
  products: (params: Record<string, unknown>) => request<ProductListResponse>(`/api/products?${queryString(params)}`),
  exportProducts: (params: Record<string, unknown>) => downloadJson(`/api/products/export?${queryString(params)}`),
  databaseBackup: () => downloadJson("/api/database/backup"),
  restoreDatabase: (file: File) => uploadDatabaseBackup(file),
  product: (id: number, params: Record<string, unknown> = {}) =>
    request<ProductDetailResponse>(`/api/products/${id}?${queryString(params)}`),
  productStores: (id: number, params: Record<string, unknown> = {}) =>
    request<ProductStoreResponse>(`/api/products/${id}/stores?${queryString(params)}`),
  refreshProductStores: (id: number, body: { region: "US" | "AU"; location: string; serpApiKey?: string; serpApiKeys?: string[] }) =>
    request<ProductStoreResponse>(`/api/products/${id}/stores`, { method: "POST", body: JSON.stringify(body) }),
  analysisSettings: () => request<AnalysisSettings>("/api/analysis-settings"),
  updateAnalysisSettings: (body: { priceMin: number; priceMax: number }) =>
    request<AnalysisSettings>("/api/analysis-settings", { method: "PUT", body: JSON.stringify(body) }),
  analysis: (params: Record<string, unknown> = {}) => request<AnalysisRow[]>(`/api/analysis?${queryString(params)}`),
  matches: (id: number, params: Record<string, unknown>) =>
    request<MatchResponse>(`/api/analysis/${id}/matches?${queryString(params)}`)
};
