import {
  BarChart3,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Database,
  Download,
  ExternalLink,
  Filter,
  History,
  LineChart,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Settings,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  Upload,
  X
} from "lucide-react";
import { type CSSProperties, FormEvent, type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  AnalysisSettings,
  AnalysisRow,
  api,
  Brand,
  Category,
  CrawlRun,
  MatchResponse,
  Product,
  ProductCategoryKey,
  ProductDetailResponse,
  ProductListResponse,
  ProductStoreResponse,
  RunListResponse,
  SerpApiKeyOption
} from "./api";
import { createPortal } from "react-dom";

type View = "products" | "analysis" | "categories" | "settings";
type CountryCode = "" | "US" | "AU";
type ProductCategoryFilter = "" | ProductCategoryKey;
type CrawlTaskKind = "blue-brand-keyword" | "keyword-only" | "plain-brand";
type CrawlTask = {
  kind: CrawlTaskKind;
  label: string;
  query: string;
  brandId?: number;
};

type ProductFilters = {
  q: string;
  q2: string;
  q3: string;
  qExclude: string;
  productCategory: ProductCategoryFilter;
  brands: string[];
  region: CountryCode;
  minPrice: string;
  maxPrice: string;
  minReviews: string;
  maxReviews: string;
  minRating: string;
  sort: string;
  order: string;
};

const defaultFilters: ProductFilters = {
  q: "",
  q2: "",
  q3: "",
  qExclude: "",
  productCategory: "engagement_ring",
  brands: [],
  region: "US",
  minPrice: "",
  maxPrice: "",
  minReviews: "",
  maxReviews: "",
  minRating: "",
  sort: "last_seen_at",
  order: "desc"
};

const BATCH_CRAWL_DELAY_MS = 15000;
type KeywordGroup = "blue" | "plain";
type AnalysisSortKey = "scarcityCoefficient" | "matchedCount" | "semrushVolume" | "avgPrice" | "medianPrice" | "priceOutlierCount" | "name";
type SortOrder = "asc" | "desc";

const PRODUCT_CATEGORY_OPTIONS: Array<{
  value: ProductCategoryKey;
  label: string;
  queryTerm: string;
  matchTerms: string[];
  excludedTerms?: string[];
  extraBrandQueryTerms?: string[];
}> = [
  { value: "engagement_ring", label: "Engagement rings", queryTerm: "engagement ring", matchTerms: ["engagement ring"] },
  { value: "wedding_ring_women", label: "Wedding rings", queryTerm: "wedding ring woman", matchTerms: ["wedding ring", "wedding band"] },
  {
    value: "wedding_ring_men",
    label: "Wedding Ring Men",
    queryTerm: "wedding ring men",
    matchTerms: ["wedding ring men", "wedding band men"],
    excludedTerms: ["woman", "women", "women's", "womens"]
  },
  {
    value: "bridal_set",
    label: "Bridal Set",
    queryTerm: "bridal set",
    matchTerms: ["bridal set", "engagement wedding set", "engagement wedding ring set"],
    extraBrandQueryTerms: ["engagement wedding ring set"]
  }
];
const ANALYSIS_SORT_OPTIONS: Array<{ value: AnalysisSortKey; label: string }> = [
  { value: "scarcityCoefficient", label: "稀缺系数" },
  { value: "matchedCount", label: "匹配款式数" },
  { value: "semrushVolume", label: "Semrush 搜索量" },
  { value: "avgPrice", label: "去极值均价" },
  { value: "medianPrice", label: "中位价" },
  { value: "priceOutlierCount", label: "异常价数量" },
  { value: "name", label: "关键词 A-Z" }
];
const COUNTRY_OPTIONS: Array<{ value: CountryCode; label: string; crawlLabel: string }> = [
  { value: "US", label: "美国", crawlLabel: "美国 Google Shopping" },
  { value: "AU", label: "澳大利亚", crawlLabel: "澳大利亚 Google Shopping" },
  { value: "", label: "全部国家", crawlLabel: "全部国家" }
];
const PAGE_SIZE_OPTIONS = [20, 50, 100, 200];
const DEFAULT_PRODUCT_PAGE_SIZE = 50;
const DEFAULT_RUN_PAGE_SIZE = 20;
const DEFAULT_MATCH_PAGE_SIZE = 100;
const SERPAPI_KEYS_STORAGE_KEY = "googleshopping.serpapiKeys";

function uniqueKeywords(values: string[]) {
  return values
    .map((item) => item.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .filter((item, index, all) => all.indexOf(item) === index);
}

function loadStoredSerpApiKeys() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(SERPAPI_KEYS_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => ({
        id: String(item.id ?? crypto.randomUUID()),
        key: String(item.key ?? "").trim(),
        note: String(item.note ?? ""),
        source: item.source === "env" ? "env" : "custom"
      }))
      .filter((item): item is SerpApiKeyOption => Boolean(item.key));
  } catch {
    return [];
  }
}

function wait(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function isAntiBotError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /anti-bot|verification|unusual traffic|not a robot|验证|人机/i.test(message);
}

function money(value: number | null | undefined, currency = "USD") {
  if (value === null || value === undefined) return "-";
  return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(value);
}

function compactNumber(value: number | null | undefined) {
  if (value === null || value === undefined) return "-";
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

function plainNumber(value: number | null | undefined) {
  if (value === null || value === undefined) return "-";
  return new Intl.NumberFormat("en-US").format(value);
}

function dateTime(value: string | null | undefined) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function fullDateTime(value: string | null | undefined) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function statusText(status: CrawlRun["status"]) {
  if (status === "completed") return "完成";
  if (status === "failed") return "失败";
  return "运行中";
}

function countryLabel(value: string | null | undefined) {
  return COUNTRY_OPTIONS.find((option) => option.value === value)?.label ?? value ?? "-";
}

function productCategoryOption(value: string | null | undefined) {
  return PRODUCT_CATEGORY_OPTIONS.find((option) => option.value === value) ?? PRODUCT_CATEGORY_OPTIONS[0];
}

function productCategoryLabel(value: string | null | undefined) {
  return productCategoryOption(value).label;
}

function categoryProductCategory(category: Category): ProductCategoryKey {
  return category.productCategory ?? category.product_category ?? "engagement_ring";
}

function categoryVolume(category: Category) {
  return category.semrushVolume ?? category.semrush_volume ?? 0;
}

function categoryNegativeTerms(category: Category) {
  return category.negativeTerms ?? category.negative_terms ?? [];
}

function categoryGroup(category: Category): KeywordGroup {
  return category.keywordGroup ?? category.keyword_group ?? "plain";
}

function brandGroup(brand: Brand): KeywordGroup {
  return brand.brandGroup ?? brand.brand_group ?? "plain";
}

function brandProductCount(brand: Brand) {
  return brand.productCount ?? brand.product_count ?? 0;
}

function groupLabel(group: KeywordGroup) {
  return group === "blue" ? "蓝色" : "普通";
}

function keywordGroupLabel(group: KeywordGroup) {
  return group === "blue" ? "蓝色类目词" : "普通类目词";
}

function brandGroupLabel(group: KeywordGroup) {
  return group === "blue" ? "蓝色品牌" : "非蓝品牌";
}

function crawlBrandQuery(brand: Brand) {
  return (brand.query || brand.name).replace(/\s+/g, " ").trim();
}

function escapedRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function categoryCrawlTerm(category: Category, productCategory: ProductCategoryKey) {
  const categoryOption = productCategoryOption(productCategory);
  const removableTerms = [
    categoryOption.queryTerm,
    "engagement rings",
    "engagement ring",
    "wedding rings",
    "wedding ring",
    "wedding bands",
    "wedding band",
    "women's",
    "womens",
    "women",
    "woman",
    "men's",
    "mens",
    "men",
    "man"
  ]
    .map((term) => term.replace(/\s+/g, " ").trim().toLowerCase())
    .filter(Boolean)
    .filter((term, index, all) => all.indexOf(term) === index)
    .sort((left, right) => right.length - left.length);

  let term = category.name.replace(/\s+/g, " ").trim().toLowerCase();
  for (const removable of removableTerms) {
    term = term.replace(new RegExp(`\\b${escapedRegExp(removable)}\\b`, "gi"), " ");
  }
  return term.replace(/\s+/g, " ").trim();
}

function categoryCrawlQuery(category: Category, productCategory: ProductCategoryKey, brand?: Brand) {
  const categoryOption = productCategoryOption(productCategory);
  const term = categoryCrawlTerm(category, productCategory);
  return [brand ? crawlBrandQuery(brand) : "", term, categoryOption.queryTerm]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildRuleCrawlTasks(selectedBrands: Brand[], selectedCategories: Category[], productCategory: ProductCategoryKey): CrawlTask[] {
  const categoryOption = productCategoryOption(productCategory);
  const brandCategories = selectedCategories.filter((category) => categoryGroup(category) === "blue");
  const plainCategories = selectedCategories.filter((category) => categoryGroup(category) !== "blue");
  const tasks: CrawlTask[] = [];

  for (const brand of selectedBrands.filter((item) => brandGroup(item) === "blue")) {
    for (const category of brandCategories) {
      const query = categoryCrawlQuery(category, productCategory, brand);
      tasks.push({
        kind: "blue-brand-keyword",
        brandId: brand.id,
        label: `${brand.name} + ${category.name}`,
        query
      });
    }
    for (const extraTerm of categoryOption.extraBrandQueryTerms ?? []) {
      tasks.push({
        kind: "blue-brand-keyword",
        brandId: brand.id,
        label: `${brand.name} + ${extraTerm}`,
        query: `${crawlBrandQuery(brand)} ${extraTerm}`.replace(/\s+/g, " ").trim()
      });
    }
  }

  for (const brand of selectedBrands.filter((item) => brandGroup(item) !== "blue")) {
    const query = [crawlBrandQuery(brand), categoryOption.queryTerm]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    tasks.push({
      kind: "plain-brand",
      brandId: brand.id,
      label: `${brand.name} + ${categoryOption.queryTerm}`,
      query
    });
  }

  for (const category of plainCategories) {
    tasks.push({
      kind: "keyword-only",
      label: `${category.name} + ${categoryOption.queryTerm}`,
      query: categoryCrawlQuery(category, productCategory)
    });
  }

  const seen = new Set<string>();
  return tasks.filter((task) => {
    const key = `${task.brandId ?? "keyword"}::${task.query.toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function crawlTaskSummary(tasks: CrawlTask[], productCategory: ProductCategoryKey) {
  const blueBrandKeyword = tasks.filter((task) => task.kind === "blue-brand-keyword").length;
  const keywordOnly = tasks.filter((task) => task.kind === "keyword-only").length;
  const plainBrand = tasks.filter((task) => task.kind === "plain-brand").length;
  return [
    blueBrandKeyword ? `品牌词+类目词 ${blueBrandKeyword}` : "",
    plainBrand ? `非蓝品牌+主类目词 ${plainBrand}` : "",
    keywordOnly ? `普通类目词+主类目词 ${keywordOnly}` : ""
  ].filter(Boolean).join("，");
}

function sourcePayload(snapshot: ProductDetailResponse["snapshots"][number] | undefined) {
  if (!snapshot?.source_payload) return null;
  try {
    return JSON.parse(snapshot.source_payload) as {
      source?: string;
      section?: string;
      category?: string | null;
      googleProductId?: string | null;
      item?: Record<string, unknown>;
    };
  } catch {
    return null;
  }
}

function payloadText(value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  return String(value);
}

function uniqueRows(rows: Array<{ label: string; value: string | null | undefined }>) {
  const seen = new Set<string>();
  return rows.filter((row): row is { label: string; value: string } => {
    if (!row.value) return false;
    const key = row.value.trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizedUrlKey(value: string | null | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    url.hash = "";
    const params = Array.from(url.searchParams.entries()).sort(([left], [right]) => left.localeCompare(right));
    url.search = "";
    params.forEach(([key, paramValue]) => url.searchParams.append(key, paramValue));
    return url.toString().replace(/\/$/, "");
  } catch {
    return value.trim().replace(/\/$/, "");
  }
}

function googleShoppingProductId(value: string | null | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    const fromPath = url.pathname.match(/\/shopping\/product\/(\d+)/)?.[1];
    if (fromPath) return fromPath;
    const prds = url.searchParams.get("prds") ?? "";
    return decodeURIComponent(prds).match(/(?:productid|pid|gpcid):(\d+)/i)?.[1] ?? null;
  } catch {
    return value.match(/\/shopping\/product\/(\d+)/)?.[1] ?? value.match(/(?:productid|pid|gpcid):(\d+)/i)?.[1] ?? null;
  }
}

function sameProductUrl(left: string | null | undefined, right: string | null | undefined) {
  const leftKey = normalizedUrlKey(left);
  const rightKey = normalizedUrlKey(right);
  if (!leftKey || !rightKey) return false;
  if (leftKey === rightKey) return true;

  const leftGoogleId = googleShoppingProductId(leftKey);
  const rightGoogleId = googleShoppingProductId(rightKey);
  return Boolean(leftGoogleId && rightGoogleId && leftGoogleId === rightGoogleId);
}

function isGoogleShoppingUrl(value: string | null | undefined) {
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

function Stat({ label, value, tone }: { label: string; value: string; tone?: "teal" | "amber" | "rose" | "blue" }) {
  return (
    <div className={`stat ${tone ?? ""}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function EmptyState({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="empty-state">
      <Database size={28} />
      <strong>{title}</strong>
      <span>{detail}</span>
    </div>
  );
}

function ProductImage({ product }: { product: Pick<Product, "image_url" | "title"> }) {
  const [failed, setFailed] = useState(false);
  const [previewPosition, setPreviewPosition] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    setFailed(false);
    setPreviewPosition(null);
  }, [product.image_url]);

  if (!product.image_url || /favicon/i.test(product.image_url) || failed) {
    return <div className="product-thumb placeholder">No image</div>;
  }

  function updatePreviewPosition(event: ReactMouseEvent) {
    const size = 500;
    const gap = 18;
    const margin = 12;
    let left = event.clientX + gap;
    if (left + size > window.innerWidth - margin) left = event.clientX - size - gap;
    left = Math.max(margin, Math.min(left, window.innerWidth - size - margin));

    let top = event.clientY - size / 2;
    top = Math.max(margin, Math.min(top, window.innerHeight - size - margin));
    setPreviewPosition({ left, top });
  }

  return (
    <span className="product-image-wrap">
      <img
        className="product-thumb"
        src={product.image_url}
        alt={product.title}
        loading="lazy"
        onMouseEnter={updatePreviewPosition}
        onMouseMove={updatePreviewPosition}
        onMouseLeave={() => setPreviewPosition(null)}
        onError={() => setFailed(true)}
      />
      {previewPosition && createPortal(
        <span className="image-zoom-preview" style={{ left: previewPosition.left, top: previewPosition.top }}>
          <img src={product.image_url} alt={product.title} />
        </span>,
        document.body
      )}
    </span>
  );
}

function BrandMultiFilter({
  brands,
  selectedBrands,
  onChange,
  label = "品牌"
}: {
  brands: Brand[];
  selectedBrands: string[];
  onChange: (brands: string[]) => void;
  label?: string;
}) {
  const [brandSearch, setBrandSearch] = useState("");
  const filteredBrands = useMemo(() => {
    const keyword = brandSearch.trim().toLowerCase();
    if (!keyword) return brands;
    return brands.filter((brand) => brand.name.toLowerCase().includes(keyword));
  }, [brands, brandSearch]);
  const selectedBrandSet = useMemo(() => new Set(selectedBrands), [selectedBrands]);
  const allFilteredSelected = filteredBrands.length > 0 && filteredBrands.every((brand) => selectedBrandSet.has(brand.name));

  const toggleBrand = (brandName: string) => {
    onChange(
      selectedBrandSet.has(brandName)
        ? selectedBrands.filter((name) => name !== brandName)
        : [...selectedBrands, brandName]
    );
  };

  const toggleFilteredBrands = () => {
    if (allFilteredSelected) {
      onChange(selectedBrands.filter((name) => !filteredBrands.some((brand) => brand.name === name)));
      return;
    }
    onChange(Array.from(new Set([...selectedBrands, ...filteredBrands.map((brand) => brand.name)])));
  };

  return (
    <details className="brand-multi-filter">
      <summary>
        <span>{label}</span>
        <strong>{selectedBrands.length > 0 ? `已选 ${selectedBrands.length}` : "全部品牌"}</strong>
      </summary>
      <div className="brand-filter-popover">
        <label className="input-shell search-shell">
          <Search size={16} />
          <input value={brandSearch} onChange={(event) => setBrandSearch(event.target.value)} placeholder="搜索品牌后勾选" />
        </label>
        <div className="brand-filter-actions">
          <label>
            <input type="checkbox" checked={allFilteredSelected} onChange={toggleFilteredBrands} />
            <span>{brandSearch.trim() ? "勾选当前结果" : "全选品牌"}</span>
          </label>
          {selectedBrands.length > 0 && (
            <button type="button" onClick={() => onChange([])}>清空</button>
          )}
        </div>
        <div className="brand-filter-options">
          {filteredBrands.map((brand) => (
            <label key={brand.id} className="brand-filter-option">
              <input
                type="checkbox"
                checked={selectedBrandSet.has(brand.name)}
                onChange={() => toggleBrand(brand.name)}
              />
              <span>{brand.name}</span>
              <strong className="brand-product-count">{plainNumber(brandProductCount(brand))} 款</strong>
            </label>
          ))}
          {filteredBrands.length === 0 && <div className="brand-filter-empty">没有匹配品牌</div>}
        </div>
      </div>
    </details>
  );
}

function FilterBar({
  filters,
  onChange,
  brands,
  compact = false,
  hideBrand = false,
  hideProductCategory = false,
  hideRegion = false,
  extraTitleSearch = false
}: {
  filters: ProductFilters;
  onChange: (filters: ProductFilters) => void;
  brands: Brand[];
  compact?: boolean;
  hideBrand?: boolean;
  hideProductCategory?: boolean;
  hideRegion?: boolean;
  extraTitleSearch?: boolean;
}) {
  const patch = <K extends keyof ProductFilters>(key: K, value: ProductFilters[K]) => onChange({ ...filters, [key]: value });
  const selectedBrands = filters.brands ?? [];
  return (
    <div className={`filter-bar ${compact ? "compact" : ""} ${extraTitleSearch ? "product-filter-bar" : ""}`}>
      <label className="input-shell search-shell title-search">
        <Search size={16} />
        <input value={filters.q} onChange={(event) => patch("q", event.target.value)} placeholder="标题模糊搜索" />
      </label>
      {extraTitleSearch && (
        <>
          <label className="input-shell search-shell title-search">
            <Search size={16} />
            <input value={filters.q2} onChange={(event) => patch("q2", event.target.value)} placeholder="标题关键词 2" />
          </label>
          <label className="input-shell search-shell title-search">
            <Search size={16} />
            <input value={filters.q3} onChange={(event) => patch("q3", event.target.value)} placeholder="标题关键词 3" />
          </label>
          <label className="input-shell exclude-search title-search">
            <X size={16} />
            <input value={filters.qExclude} onChange={(event) => patch("qExclude", event.target.value)} placeholder="标题排除词" />
          </label>
        </>
      )}
      {!hideProductCategory && (
        <label className="input-shell category-filter">
          <span>类目</span>
          <select value={filters.productCategory} onChange={(event) => patch("productCategory", event.target.value as ProductCategoryFilter)}>
            <option value="">全部类目</option>
            {PRODUCT_CATEGORY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {!hideBrand && (
        <BrandMultiFilter brands={brands} selectedBrands={selectedBrands} onChange={(nextBrands) => patch("brands", nextBrands)} />
      )}
      {!hideRegion && (
        <label className="input-shell country-filter">
          <span>国家</span>
          <select value={filters.region} onChange={(event) => patch("region", event.target.value as CountryCode)}>
            {COUNTRY_OPTIONS.map((option) => (
              <option key={option.value || "all"} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="input-shell number-filter">
        <span>最低价</span>
        <input inputMode="numeric" value={filters.minPrice} onChange={(event) => patch("minPrice", event.target.value)} />
      </label>
      <label className="input-shell number-filter">
        <span>最高价</span>
        <input inputMode="numeric" value={filters.maxPrice} onChange={(event) => patch("maxPrice", event.target.value)} />
      </label>
      <label className="input-shell number-filter">
        <span>评论≥</span>
        <input inputMode="numeric" value={filters.minReviews} onChange={(event) => patch("minReviews", event.target.value)} />
      </label>
      <label className="input-shell number-filter">
        <span>星级≥</span>
        <input inputMode="decimal" value={filters.minRating} onChange={(event) => patch("minRating", event.target.value)} />
      </label>
      <label className="input-shell sort-filter">
        <SlidersHorizontal size={16} />
        <select value={`${filters.sort}:${filters.order}`} onChange={(event) => {
          const [sort, order] = event.target.value.split(":");
          onChange({ ...filters, sort, order });
        }}>
          <option value="last_seen_at:desc">最近抓取</option>
          <option value="price:asc">价格低到高</option>
          <option value="price:desc">价格高到低</option>
          <option value="review_count:desc">评论数高到低</option>
          <option value="rating:desc">星级高到低</option>
          <option value="discount_percent:desc">折扣高到低</option>
          <option value="title:asc">标题 A-Z</option>
        </select>
      </label>
    </div>
  );
}

function ProductTable({
  products,
  onSelect,
  selectedId
}: {
  products: Product[];
  onSelect: (product: Product) => void;
  selectedId?: number | null;
}) {
  if (products.length === 0) {
    return <EmptyState title="还没有匹配的商品" detail="先运行一次品牌抓取，或调整筛选条件。" />;
  }
  return (
    <div className="table-wrap">
      <table className="product-table">
        <thead>
          <tr>
            <th>商品</th>
            <th>类目</th>
            <th>国家</th>
            <th>价格</th>
            <th>折扣</th>
            <th>星级</th>
            <th>评论</th>
            <th>唯一线索</th>
            <th>抓取时间</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {products.map((product) => (
            <tr
              key={product.id}
              className={selectedId === product.id ? "selected" : ""}
              onClick={() => onSelect(product)}
            >
              <td>
                <div className="product-cell">
                  <ProductImage product={product} />
                  <div>
                    <strong>{product.title}</strong>
                    <span>{product.brand}{product.merchant ? ` · ${product.merchant}` : ""}</span>
                  </div>
                </div>
              </td>
              <td>{product.latest_product_category ? productCategoryLabel(product.latest_product_category) : "-"}</td>
              <td>{countryLabel(product.latest_region)}</td>
              <td className="numeric">{money(product.price, product.currency ?? undefined)}</td>
              <td className="numeric">{product.discount_percent ? `${product.discount_percent}%` : "-"}</td>
              <td className="numeric">
                <span className="rating"><Star size={14} />{product.rating ?? "-"}</span>
              </td>
              <td className="numeric">{plainNumber(product.review_count)}</td>
              <td>
                <code>{product.google_product_id || product.sku || product.offer_id || product.product_code || "hash"}</code>
              </td>
              <td>{dateTime(product.latest_captured_at || product.last_seen_at)}</td>
              <td className="row-arrow"><ChevronRight size={18} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Pagination({
  total,
  page,
  pageSize,
  itemLabel,
  onPageChange,
  onPageSizeChange
}: {
  total: number;
  page: number;
  pageSize: number;
  itemLabel: string;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const [draftPage, setDraftPage] = useState(String(safePage));
  const start = total === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const end = Math.min(total, safePage * pageSize);

  useEffect(() => {
    setDraftPage(String(safePage));
  }, [safePage]);

  function jumpToPage(event: FormEvent) {
    event.preventDefault();
    const parsed = Number(draftPage);
    if (!Number.isFinite(parsed)) {
      setDraftPage(String(safePage));
      return;
    }
    const nextPage = Math.min(Math.max(1, Math.trunc(parsed)), totalPages);
    onPageChange(nextPage);
    setDraftPage(String(nextPage));
  }

  if (total === 0) return null;

  return (
    <div className="pagination-bar">
      <span>
        显示 {plainNumber(start)}-{plainNumber(end)} / 共 {plainNumber(total)} {itemLabel}
      </span>
      <div className="pagination-actions">
        <label className="pagination-page-size">
          <span>每页</span>
          <select
            value={pageSize}
            onChange={(event) => onPageSizeChange(Number(event.target.value))}
            aria-label={`每页显示${itemLabel}数量`}
          >
            {PAGE_SIZE_OPTIONS.map((option) => (
              <option key={option} value={option}>{option}</option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => onPageChange(1)} disabled={safePage === 1} aria-label="第一页" title="第一页">
          <ChevronsLeft size={16} />
        </button>
        <button type="button" onClick={() => onPageChange(safePage - 1)} disabled={safePage === 1} aria-label="上一页" title="上一页">
          <ChevronLeft size={16} />
        </button>
        <strong>{safePage} / {totalPages}</strong>
        <form className="pagination-jump" onSubmit={jumpToPage}>
          <span>跳至</span>
          <input
            type="number"
            min={1}
            max={totalPages}
            value={draftPage}
            onChange={(event) => setDraftPage(event.target.value)}
            aria-label="跳转页码"
          />
          <button type="submit">跳转</button>
        </form>
        <button
          type="button"
          onClick={() => onPageChange(safePage + 1)}
          disabled={safePage === totalPages}
          aria-label="下一页"
          title="下一页"
        >
          <ChevronRight size={16} />
        </button>
        <button
          type="button"
          onClick={() => onPageChange(totalPages)}
          disabled={safePage === totalPages}
          aria-label="最后一页"
          title="最后一页"
        >
          <ChevronsRight size={16} />
        </button>
      </div>
    </div>
  );
}

function PriceChart({ snapshots }: { snapshots: ProductDetailResponse["snapshots"] }) {
  const points = snapshots
    .filter((snapshot) => typeof snapshot.price === "number")
    .slice()
    .reverse();
  if (points.length === 0) {
    return <div className="chart-empty">暂无价格历史</div>;
  }

  const prices = points.map((point) => point.price as number);
  const currency = points[points.length - 1]?.currency ?? "USD";
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const range = Math.max(1, max - min);
  const coordinates = points.map((point, index) => {
    const x = points.length === 1 ? 160 : 20 + (index / Math.max(1, points.length - 1)) * 280;
    const y = 110 - (((point.price as number) - min) / range) * 88;
    return `${x},${y}`;
  });

  return (
    <div className="chart-block">
      <svg viewBox="0 0 320 130" role="img" aria-label="价格历史图">
        <line x1="20" x2="300" y1="110" y2="110" />
        <line x1="20" x2="20" y1="18" y2="110" />
        <polyline points={coordinates.join(" ")} />
        {coordinates.map((point, index) => {
          const [x, y] = point.split(",").map(Number);
          return <circle key={`${point}-${index}`} cx={x} cy={y} r="4" />;
        })}
      </svg>
      <div className="chart-labels">
        <span>{money(min, currency)}</span>
        <span>{money(max, currency)}</span>
      </div>
    </div>
  );
}

function defaultStoreLocation(region: string | null | undefined) {
  return region === "AU" ? "Sydney NSW 2000" : "New York, NY 10001";
}

function StoreAvailabilityPanel({ productId, region }: { productId: number; region: "US" | "AU" }) {
  const [location, setLocation] = useState(defaultStoreLocation(region));
  const [storeData, setStoreData] = useState<ProductStoreResponse | null>(null);
  const [loadingStores, setLoadingStores] = useState(false);
  const [storeMessage, setStoreMessage] = useState("");

  async function loadLast(nextLocation?: string) {
    setLoadingStores(true);
    setStoreMessage("");
    try {
      const response = await api.productStores(productId, {
        region,
        location: nextLocation?.trim() || undefined
      });
      setStoreData(response);
      if (response.query?.location) setLocation(response.query.location);
      if (!response.query) setStoreMessage("还没有上次查询结果。");
    } catch (error) {
      setStoreMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLoadingStores(false);
    }
  }

  async function refreshStores() {
    const nextLocation = location.trim();
    if (!nextLocation) {
      setStoreMessage("请输入城市、地址或邮编。");
      return;
    }
    setLoadingStores(true);
    setStoreMessage("");
    try {
      const response = await api.refreshProductStores(productId, { region, location: nextLocation });
      setStoreData(response);
      setStoreMessage(`已更新附近门店：${plainNumber(response.stores.length)} 条`);
    } catch (error) {
      setStoreMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLoadingStores(false);
    }
  }

  useEffect(() => {
    setLocation(defaultStoreLocation(region));
    setStoreData(null);
    setStoreMessage("");
    loadLast();
  }, [productId, region]);

  return (
    <div className="store-panel">
      <div className="store-panel-head">
        <div>
          <h3><ShoppingBag size={16} /> 附近门店</h3>
          <span>
            {storeData?.query
              ? `上次查询 ${fullDateTime(storeData.query.requested_at)}`
              : "输入位置后可查询门店库存"}
          </span>
        </div>
        {storeData?.query && (
          <div className="store-cache-badge">
            <span>{countryLabel(storeData.query.region)}</span>
            <strong>{storeData.query.location}</strong>
          </div>
        )}
      </div>
      <form className="store-query-row" onSubmit={(event) => {
        event.preventDefault();
        refreshStores();
      }}>
        <label className="input-shell">
          <span>位置</span>
          <input
            value={location}
            onChange={(event) => setLocation(event.target.value)}
            placeholder={region === "AU" ? "Sydney NSW 2000" : "New York, NY 10001"}
            disabled={loadingStores}
          />
        </label>
        <div className="store-query-actions">
          <button className="primary-button store-query-submit" type="submit" disabled={loadingStores || !location.trim()}>
            <RefreshCw size={15} className={loadingStores ? "spin" : ""} />
            {loadingStores ? "查询中" : "查询新的"}
          </button>
          {storeData?.query && (
            <button className="secondary-button" type="button" onClick={() => loadLast(location)} disabled={loadingStores}>
              查看上次
            </button>
          )}
        </div>
      </form>
      {storeMessage && <div className="store-message">{storeMessage}</div>}
      {storeData?.query && (
        <div className="store-result-list">
          {storeData.stores.length === 0 ? (
            <div className="store-empty">这次查询没有返回门店数据。</div>
          ) : (
            storeData.stores.map((store) => (
              <div className="store-result" key={store.id}>
                <div className="store-result-main">
                  <div className="store-result-title">
                    <strong>{store.name}</strong>
                    {store.distance && <span>{store.distance}</span>}
                  </div>
                  {store.address && <p>{store.address}</p>}
                  <div className="store-meta-line">
                    {store.availability && <span>{store.availability}</span>}
                    {store.hours && <span>{store.hours}</span>}
                    {store.phone && <span>{store.phone}</span>}
                  </div>
                </div>
                <div className="store-result-side">
                  <b>{money(store.price, store.currency ?? undefined)}</b>
                  {store.link && (
                    <a href={store.link} target="_blank" rel="noreferrer">
                      打开 <ExternalLink size={14} />
                    </a>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function ProductDetail({
  detail,
  onClose
}: {
  detail: ProductDetailResponse | null;
  onClose: () => void;
}) {
  if (!detail) {
    return (
      <aside className="detail-panel">
        <EmptyState title="选择一个商品" detail="点击列表行后，这里会显示历次抓取价格和识别码。" />
      </aside>
    );
  }
  const { product, snapshots } = detail;
  const latest = snapshots[0];
  const detailRegion = (latest?.region === "AU" ? "AU" : "US") as "US" | "AU";
  const payload = sourcePayload(latest);
  const payloadItem = payload?.item ?? {};
  const jsonProductId = payloadText(payloadItem.product_id) ?? payload?.googleProductId ?? null;
  const identityRows = uniqueRows([
    { label: "类目", value: latest?.product_category ? productCategoryLabel(latest.product_category) : product.latest_product_category ? productCategoryLabel(product.latest_product_category) : null },
    { label: "国家", value: countryLabel(latest?.region ?? product.latest_region) },
    { label: "Google 商品 ID", value: product.google_product_id ?? jsonProductId },
    { label: "SKU", value: product.sku },
    { label: "Offer ID", value: product.offer_id ?? payloadText(payloadItem.offer_id) },
    { label: "商品编码", value: product.product_code },
    { label: "备用商品 ID", value: payloadText(payloadItem.product_id_v2) }
  ]);
  const detailLinks = [
    ...(product.product_link && !sameProductUrl(product.product_link, product.google_shopping_link)
      ? [{ label: isGoogleShoppingUrl(product.product_link) ? "Google Shopping" : "商品链接", href: product.product_link }]
      : []),
    ...(product.google_shopping_link ? [{ label: "Google Shopping", href: product.google_shopping_link }] : []),
    ...(!product.google_shopping_link && product.product_link ? [{ label: "商品链接", href: product.product_link }] : [])
  ].filter((link, index, links) => links.findIndex((item) => normalizedUrlKey(item.href) === normalizedUrlKey(link.href)) === index);

  return (
    <aside className="detail-panel">
      <div className="detail-head">
        <div>
          <span className="eyebrow">{product.brand}</span>
          <h2>{product.title}</h2>
        </div>
        <button className="icon-button" type="button" onClick={onClose} aria-label="关闭详情" title="关闭详情">
          <X size={18} />
        </button>
      </div>
      <div className="detail-media">
        <ProductImage product={product} />
        <div className="detail-price">
          <strong>{money(latest?.price, latest?.currency ?? product.currency ?? undefined)}</strong>
          <span>{snapshots.length} 次抓取记录 · {productCategoryLabel(latest?.product_category ?? product.latest_product_category)} · {countryLabel(latest?.region ?? product.latest_region)}</span>
        </div>
      </div>
      {identityRows.length > 0 ? (
        <div className="identity-grid">
          {identityRows.map((row) => (
            <div className="identity-row" key={row.label}>
              <span>{row.label}</span>
              <code>{row.value}</code>
            </div>
          ))}
        </div>
      ) : (
        <div className="identity-note">
          <span>内部识别</span>
          <code>{product.stable_key}</code>
        </div>
      )}
      <PriceChart snapshots={snapshots} />
      {detailLinks.length > 0 && (
        <div className="link-row">
          {detailLinks.map((link) => (
            <a href={link.href} target="_blank" rel="noreferrer" key={`${link.label}-${link.href}`}>
              {link.label} <ExternalLink size={14} />
            </a>
          ))}
        </div>
      )}
      <StoreAvailabilityPanel productId={product.id} region={detailRegion} />
      <div className="snapshot-list">
        <h3><History size={16} /> 历史快照</h3>
        {snapshots.map((snapshot) => (
          <div className="snapshot-row" key={snapshot.id}>
            <div>
              <strong>{money(snapshot.price, snapshot.currency ?? undefined)}</strong>
              <span>{fullDateTime(snapshot.captured_at)} · {productCategoryLabel(snapshot.product_category)} · {countryLabel(snapshot.region)} · {snapshot.provider}</span>
            </div>
            <div>
              <span>{snapshot.rating ? `${snapshot.rating} 星` : "-"}</span>
              <span>{plainNumber(snapshot.review_count)} 评论</span>
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
}

function ProductsView({
  brands,
  products,
  productPage,
  productPageSize,
  productFilters,
  setProductFilters,
  onPageChange,
  onPageSizeChange,
  selectedProduct,
  productDetail,
  onSelectProduct,
  onCloseDetail,
  loading,
  exportingProducts,
  onExportProducts
}: {
  brands: Brand[];
  products: ProductListResponse | null;
  productPage: number;
  productPageSize: number;
  productFilters: ProductFilters;
  setProductFilters: (filters: ProductFilters) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  selectedProduct: Product | null;
  productDetail: ProductDetailResponse | null;
  onSelectProduct: (product: Product) => void;
  onCloseDetail: () => void;
  loading: boolean;
  exportingProducts: boolean;
  onExportProducts: () => void;
}) {
  return (
    <section className={`workspace ${selectedProduct ? "has-detail" : ""}`}>
      <main className="main-panel">
        <div className="product-panel-top">
          <div className="section-head">
            <div>
              <span className="eyebrow"><ShoppingBag size={14} /> 商品库</span>
              <h1>Google Shopping 商品列表</h1>
            </div>
            <div className="head-actions">
              <button
                className="secondary-button product-export-button"
                type="button"
                onClick={onExportProducts}
                disabled={exportingProducts || !products?.total}
                title="下载当前搜索结果的完整 JSON"
              >
                {exportingProducts ? <RefreshCw className="spin" size={16} /> : <Download size={16} />}
                {exportingProducts ? "导出中..." : "下载全部 JSON"}
              </button>
              <Stat label="当前结果" value={plainNumber(products?.total ?? 0)} tone="teal" />
            </div>
          </div>
          <FilterBar filters={productFilters} onChange={setProductFilters} brands={brands} extraTitleSearch />
        </div>
        <div className="product-scroll">
          {loading ? <div className="loading-line">加载商品中...</div> : (
            <ProductTable
              products={products?.rows ?? []}
              onSelect={onSelectProduct}
              selectedId={selectedProduct?.id}
            />
          )}
          {!loading && products && (
            <Pagination
              total={products.total}
              page={productPage}
              pageSize={products.pageSize || productPageSize}
              itemLabel="个商品"
              onPageChange={onPageChange}
              onPageSizeChange={onPageSizeChange}
            />
          )}
        </div>
      </main>
      {selectedProduct && <ProductDetail detail={productDetail} onClose={onCloseDetail} />}
    </section>
  );
}

function SettingsView({
  brands,
  categories,
  runs,
  runPage,
  runPageSize,
  onRunPageChange,
  onRunPageSizeChange,
  onRefresh,
  onCrawlStarted,
  onRunDeleted
}: {
  brands: Brand[];
  categories: Category[];
  runs: RunListResponse | null;
  runPage: number;
  runPageSize: number;
  onRunPageChange: (page: number) => void;
  onRunPageSizeChange: (pageSize: number) => void;
  onRefresh: () => Promise<void>;
  onCrawlStarted: () => Promise<void>;
  onRunDeleted: () => Promise<void>;
}) {
  const [brandName, setBrandName] = useState("");
  const [brandQuery, setBrandQuery] = useState("");
  const [newBrandGroup, setNewBrandGroup] = useState<KeywordGroup>("plain");
  const [keywordName, setKeywordName] = useState("");
  const [keywordVolume, setKeywordVolume] = useState("");
  const [keywordNegativeTerms, setKeywordNegativeTerms] = useState("");
  const [newKeywordGroup, setNewKeywordGroup] = useState<KeywordGroup>("plain");
  const [selectedKeywordIds, setSelectedKeywordIds] = useState<number[]>([]);
  const [selectedBrandIds, setSelectedBrandIds] = useState<number[]>([]);
  const [brandPickCount, setBrandPickCount] = useState("");
  const [editingBrandId, setEditingBrandId] = useState<number | null>(null);
  const [editingBrandName, setEditingBrandName] = useState("");
  const [editingBrandQuery, setEditingBrandQuery] = useState("");
  const [editingBrandGroup, setEditingBrandGroup] = useState<KeywordGroup>("plain");
  const [editingKeywordId, setEditingKeywordId] = useState<number | null>(null);
  const [editingKeywordName, setEditingKeywordName] = useState("");
  const [editingKeywordVolume, setEditingKeywordVolume] = useState("");
  const [editingKeywordNegativeTerms, setEditingKeywordNegativeTerms] = useState("");
  const [editingKeywordGroup, setEditingKeywordGroup] = useState<KeywordGroup>("plain");
  const [serpApiKeys, setSerpApiKeys] = useState<SerpApiKeyOption[]>([]);
  const [selectedSerpApiKeyId, setSelectedSerpApiKeyId] = useState("");
  const [newSerpApiKey, setNewSerpApiKey] = useState("");
  const [newSerpApiKeyNote, setNewSerpApiKeyNote] = useState("");
  const [crawlProductCategory, setCrawlProductCategory] = useState<ProductCategoryKey>("engagement_ring");
  const [crawlRegion, setCrawlRegion] = useState<"US" | "AU">("US");
  const [pages, setPages] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [brandDeleteMode, setBrandDeleteMode] = useState(false);
  const [pendingDeleteBrandIds, setPendingDeleteBrandIds] = useState<number[]>([]);
  const [keywordDeleteMode, setKeywordDeleteMode] = useState(false);
  const [pendingDeleteKeywordIds, setPendingDeleteKeywordIds] = useState<number[]>([]);
  const [managementOpen, setManagementOpen] = useState(false);
  const [databaseBusy, setDatabaseBusy] = useState<"backup" | "restore" | null>(null);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [crawlPanelHeight, setCrawlPanelHeight] = useState<number | null>(null);
  const [selectedRunIds, setSelectedRunIds] = useState<number[]>([]);
  const crawlPanelRef = useRef<HTMLDivElement | null>(null);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);
  const [keywordSelectionInitialized, setKeywordSelectionInitialized] = useState(false);
  const runRows = runs?.rows ?? [];
  const selectedBrandIdSet = useMemo(() => new Set(selectedBrandIds), [selectedBrandIds]);
  const selectedBrands = useMemo(() => brands.filter((brand) => selectedBrandIdSet.has(brand.id)), [brands, selectedBrandIdSet]);
  const visibleCategories = useMemo(
    () => categories.filter((category) => categoryProductCategory(category) === crawlProductCategory),
    [categories, crawlProductCategory]
  );
  const selectedKeywordIdSet = useMemo(() => new Set(selectedKeywordIds), [selectedKeywordIds]);
  const selectedKeywordCategories = useMemo(
    () => visibleCategories.filter((category) => selectedKeywordIdSet.has(category.id)),
    [visibleCategories, selectedKeywordIdSet]
  );
  const selectedRunIdSet = useMemo(() => new Set(selectedRunIds), [selectedRunIds]);
  const deletableRunRows = useMemo(() => runRows.filter((run) => run.status !== "running"), [runRows]);
  const selectedFailedRuns = useMemo(
    () => runRows.filter((run) => selectedRunIdSet.has(run.id) && run.status === "failed"),
    [runRows, selectedRunIdSet]
  );
  const allPageRunsSelected =
    deletableRunRows.length > 0 && deletableRunRows.every((run) => selectedRunIdSet.has(run.id));
  const pendingDeleteBrandIdSet = useMemo(() => new Set(pendingDeleteBrandIds), [pendingDeleteBrandIds]);
  const pendingDeleteBrands = useMemo(
    () => brands.filter((brand) => pendingDeleteBrandIdSet.has(brand.id)),
    [brands, pendingDeleteBrandIdSet]
  );
  const pendingDeleteKeywordIdSet = useMemo(() => new Set(pendingDeleteKeywordIds), [pendingDeleteKeywordIds]);
  const pendingDeleteKeywords = useMemo(
    () => categories.filter((category) => pendingDeleteKeywordIdSet.has(category.id)),
    [categories, pendingDeleteKeywordIdSet]
  );
  const crawlTasks = useMemo(
    () => buildRuleCrawlTasks(selectedBrands, selectedKeywordCategories, crawlProductCategory),
    [selectedBrands, selectedKeywordCategories, crawlProductCategory]
  );
  const crawlSummary = useMemo(() => crawlTaskSummary(crawlTasks, crawlProductCategory), [crawlTasks, crawlProductCategory]);
  const selectedSerpApiKey = useMemo(
    () => serpApiKeys.find((item) => item.id === selectedSerpApiKeyId) ?? serpApiKeys[0] ?? null,
    [serpApiKeys, selectedSerpApiKeyId]
  );
  const allBrandsSelected = brands.length > 0 && selectedBrands.length === brands.length;
  const allKeywordsSelected = visibleCategories.length > 0 && selectedKeywordCategories.length === visibleCategories.length;
  const selectionPanelStyle = crawlPanelHeight
    ? ({ "--selection-panel-height": `${crawlPanelHeight}px` } as CSSProperties)
    : undefined;

  useEffect(() => {
    let cancelled = false;

    async function loadSerpApiKeys() {
      try {
        let serverKeys = await api.serpapiKeys();
        const storedKeys = loadStoredSerpApiKeys().filter((item) => item.source === "custom");
        const missingStoredKeys = storedKeys.filter((item) => !serverKeys.some((serverKey) => serverKey.key === item.key));
        let migrated = 0;
        const failed: string[] = [];

        for (const item of missingStoredKeys) {
          try {
            await api.createSerpApiKey({ key: item.key, note: item.note });
            migrated += 1;
          } catch (error) {
            failed.push(error instanceof Error ? error.message : String(error));
          }
        }

        if (missingStoredKeys.length > 0) {
          serverKeys = await api.serpapiKeys();
        }
        if (storedKeys.length > 0 && failed.length === 0) {
          window.localStorage.removeItem(SERPAPI_KEYS_STORAGE_KEY);
        }
        if (cancelled) return;

        setSerpApiKeys(serverKeys);
        setSelectedSerpApiKeyId((current) => serverKeys.find((item) => item.id === current)?.id ?? serverKeys[0]?.id ?? "");
        if (migrated > 0 || failed.length > 0) {
          const failedText = failed.length ? `，失败 ${failed.length} 个：${failed.slice(0, 2).join("；")}` : "";
          setMessage(`已迁移 ${migrated} 个浏览器本地 SerpApi Key 到数据库${failedText}`);
        }
      } catch (error) {
        if (!cancelled) setMessage(error instanceof Error ? error.message : String(error));
      }
    }

    loadSerpApiKeys();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setSelectedSerpApiKeyId((current) => serpApiKeys.find((item) => item.id === current)?.id ?? serpApiKeys[0]?.id ?? "");
  }, [serpApiKeys]);

  useEffect(() => {
    const node = crawlPanelRef.current;
    if (!node) return;

    const updateHeight = () => {
      setCrawlPanelHeight(Math.ceil(node.getBoundingClientRect().height));
    };

    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(node);
    window.addEventListener("resize", updateHeight);

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateHeight);
    };
  }, []);

  useEffect(() => {
    if (!managementOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setManagementOpen(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [managementOpen]);

  useEffect(() => {
    const validIds = new Set(brands.map((brand) => brand.id));
    setSelectedBrandIds((current) => {
      const kept = current.filter((id) => validIds.has(id));
      return kept.length === current.length ? current : kept;
    });
    setPendingDeleteBrandIds((current) => current.filter((id) => validIds.has(id)));
    if (editingBrandId && !validIds.has(editingBrandId)) cancelEditingBrand();
  }, [brands]);

  useEffect(() => {
    const validIds = new Set(visibleCategories.map((category) => category.id));
    setPendingDeleteKeywordIds((current) => current.filter((id) => validIds.has(id)));
    if (editingKeywordId && !validIds.has(editingKeywordId)) cancelEditingKeyword();
    if (!keywordSelectionInitialized && visibleCategories.length > 0) {
      setSelectedKeywordIds(visibleCategories.map((category) => category.id));
      setKeywordSelectionInitialized(true);
      return;
    }
    setSelectedKeywordIds((current) => {
      const kept = current.filter((id) => validIds.has(id));
      if (kept.length === 0 && current.length > 0 && visibleCategories.length > 0) {
        return visibleCategories.map((category) => category.id);
      }
      return kept.length === current.length ? current : kept;
    });
  }, [visibleCategories, keywordSelectionInitialized]);

  useEffect(() => {
    const visibleIds = new Set(runRows.map((run) => run.id));
    setSelectedRunIds((current) => current.filter((id) => visibleIds.has(id)));
  }, [runs]);

  function toggleBrand(brandId: number, checked: boolean) {
    setSelectedBrandIds((current) => {
      if (checked) return current.includes(brandId) ? current : [...current, brandId];
      return current.filter((id) => id !== brandId);
    });
  }

  function toggleAllBrands(checked: boolean) {
    setSelectedBrandIds(checked ? brands.map((brand) => brand.id) : []);
  }

  function toggleCrawlKeyword(categoryId: number, checked: boolean) {
    setSelectedKeywordIds((current) => {
      if (checked) return current.includes(categoryId) ? current : [...current, categoryId];
      return current.filter((id) => id !== categoryId);
    });
  }

  function toggleAllKeywords(checked: boolean) {
    setSelectedKeywordIds(checked ? visibleCategories.map((category) => category.id) : []);
  }

  function selectFirstBrands() {
    const count = Math.max(0, Math.min(brands.length, Math.trunc(Number(brandPickCount) || 0)));
    setSelectedBrandIds(brands.slice(0, count).map((brand) => brand.id));
  }

  function updateSerpApiKeyNote(id: string, note: string) {
    setSerpApiKeys((current) => current.map((item) => item.id === id ? { ...item, note } : item));
  }

  async function persistSerpApiKeyNote(item: SerpApiKeyOption) {
    try {
      const updated = await api.updateSerpApiKey(item.id, { note: item.note });
      setSerpApiKeys((current) => current.map((currentItem) => currentItem.id === updated.id ? updated : currentItem));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }

  async function addSerpApiKey() {
    const key = newSerpApiKey.trim();
    if (!key) return;
    const note = newSerpApiKeyNote.trim();
    const existing = serpApiKeys.find((item) => item.key === key);
    if (existing) {
      setSelectedSerpApiKeyId(existing.id);
      if (note) {
        updateSerpApiKeyNote(existing.id, note);
        setBusy(true);
        setMessage("");
        try {
          const updated = await api.updateSerpApiKey(existing.id, { note });
          setSerpApiKeys((current) => current.map((item) => item.id === updated.id ? updated : item));
          setMessage("SerpApi Key 备注已更新");
        } catch (error) {
          setMessage(error instanceof Error ? error.message : String(error));
        } finally {
          setBusy(false);
        }
      } else {
        setMessage("这个 SerpApi Key 已存在");
      }
      setNewSerpApiKey("");
      setNewSerpApiKeyNote("");
      return;
    }

    setBusy(true);
    setMessage("");
    try {
      const created = await api.createSerpApiKey({ key, note });
      setSerpApiKeys((current) => [...current.filter((item) => item.key !== created.key), created]);
      setSelectedSerpApiKeyId(created.id);
      setNewSerpApiKey("");
      setNewSerpApiKeyNote("");
      window.localStorage.removeItem(SERPAPI_KEYS_STORAGE_KEY);
      setMessage("SerpApi Key 已保存到数据库");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function removeSerpApiKey(id: string) {
    const target = serpApiKeys.find((item) => item.id === id);
    if (!target) return;
    setBusy(true);
    setMessage("");
    try {
      await api.deleteSerpApiKey(id);
      setSerpApiKeys((current) => current.filter((item) => item.id !== id));
      setMessage(target.source === "env" ? "默认 SerpApi Key 已隐藏" : "SerpApi Key 已删除");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  function togglePendingBrandDelete(brandId: number) {
    setPendingDeleteBrandIds((current) =>
      current.includes(brandId) ? current.filter((id) => id !== brandId) : [...current, brandId]
    );
  }

  function togglePendingKeywordDelete(categoryId: number) {
    setPendingDeleteKeywordIds((current) =>
      current.includes(categoryId) ? current.filter((id) => id !== categoryId) : [...current, categoryId]
    );
  }

  function toggleRun(runId: number, checked: boolean) {
    setSelectedRunIds((current) => {
      if (checked) return current.includes(runId) ? current : [...current, runId];
      return current.filter((id) => id !== runId);
    });
  }

  function togglePageRuns(checked: boolean) {
    const pageRunIds = deletableRunRows.map((run) => run.id);
    setSelectedRunIds((current) => {
      if (!checked) return current.filter((id) => !pageRunIds.includes(id));
      return Array.from(new Set([...current, ...pageRunIds]));
    });
  }

  function startEditingBrand(brand: Brand) {
    setEditingBrandId(brand.id);
    setEditingBrandName(brand.name);
    setEditingBrandQuery(brand.query || brand.name);
    setEditingBrandGroup(brandGroup(brand));
    setBrandDeleteMode(false);
    setPendingDeleteBrandIds([]);
    setMessage("");
  }

  function cancelEditingBrand() {
    setEditingBrandId(null);
    setEditingBrandName("");
    setEditingBrandQuery("");
    setEditingBrandGroup("plain");
  }

  async function saveBrandEdit() {
    if (!editingBrandId) return;
    setBusy(true);
    setMessage("");
    try {
      const updated = await api.updateBrand(editingBrandId, {
        name: editingBrandName,
        query: editingBrandQuery,
        brandGroup: editingBrandGroup
      });
      cancelEditingBrand();
      await onRefresh();
      setMessage(`品牌已更新：${updated.name}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  function startEditingKeyword(category: Category) {
    setEditingKeywordId(category.id);
    setEditingKeywordName(category.name);
    setEditingKeywordVolume(String(categoryVolume(category)));
    setEditingKeywordNegativeTerms(categoryNegativeTerms(category).join(", "));
    setEditingKeywordGroup(categoryGroup(category));
    setKeywordDeleteMode(false);
    setPendingDeleteKeywordIds([]);
    setMessage("");
  }

  function cancelEditingKeyword() {
    setEditingKeywordId(null);
    setEditingKeywordName("");
    setEditingKeywordVolume("");
    setEditingKeywordNegativeTerms("");
    setEditingKeywordGroup("plain");
  }

  async function saveKeywordEdit() {
    if (!editingKeywordId) return;
    const currentCategory = categories.find((category) => category.id === editingKeywordId);
    setBusy(true);
    setMessage("");
    try {
      const updated = await api.updateCategory(editingKeywordId, {
        productCategory: currentCategory ? categoryProductCategory(currentCategory) : crawlProductCategory,
        name: editingKeywordName,
        semrushVolume: Number(editingKeywordVolume),
        synonyms: currentCategory?.synonyms.join(", ") ?? "",
        negativeTerms: editingKeywordNegativeTerms,
        keywordGroup: editingKeywordGroup
      });
      cancelEditingKeyword();
      await onRefresh();
      setMessage(`关键词已更新：${updated.name}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function submitBrand(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      await api.createBrand({ name: brandName, query: brandQuery, brandGroup: newBrandGroup });
      setBrandName("");
      setBrandQuery("");
      setNewBrandGroup("plain");
      await onRefresh();
      setMessage("品牌已添加");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function submitKeyword(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const created = await api.createCategory({
        productCategory: crawlProductCategory,
        name: keywordName,
        semrushVolume: Number(keywordVolume),
        synonyms: "",
        negativeTerms: keywordNegativeTerms,
        keywordGroup: newKeywordGroup
      });
      if (created.id) setSelectedKeywordIds((current) => current.includes(created.id) ? current : [...current, created.id]);
      setKeywordName("");
      setKeywordVolume("");
      setKeywordNegativeTerms("");
      setNewKeywordGroup("plain");
      await onRefresh();
      setMessage("关键词已添加");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function completeBrandDeletion() {
    if (busy) return;
    if (!brandDeleteMode) {
      cancelEditingBrand();
      setBrandDeleteMode(true);
      setPendingDeleteBrandIds([]);
      setMessage("请选择要删除的品牌，然后点击完成删除。");
      return;
    }

    if (pendingDeleteBrands.length === 0) {
      setBrandDeleteMode(false);
      setMessage("");
      return;
    }

    const preview = pendingDeleteBrands
      .slice(0, 8)
      .map((brand) => brand.name)
      .join("、");
    const extra = pendingDeleteBrands.length > 8 ? ` 等 ${pendingDeleteBrands.length} 个品牌` : "";
    const confirmed = window.confirm(`确认删除 ${preview}${extra}？这会同时删除这些品牌的抓取记录、商品和价格快照。`);
    if (!confirmed) return;

    setBusy(true);
    setMessage("");
    const deleted: string[] = [];
    const failed: string[] = [];
    let deletedRuns = 0;
    let deletedProducts = 0;
    let deletedSnapshots = 0;
    try {
      for (const brand of pendingDeleteBrands) {
        try {
          const result = await api.deleteBrand(brand.id);
          deleted.push(result.brandName);
          deletedRuns += result.deletedRuns;
          deletedProducts += result.deletedProducts;
          deletedSnapshots += result.deletedSnapshots;
        } catch (error) {
          failed.push(`${brand.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const deletedIds = new Set(pendingDeleteBrands.filter((brand) => deleted.includes(brand.name)).map((brand) => brand.id));
      setSelectedBrandIds((current) => current.filter((id) => !deletedIds.has(id)));
      setPendingDeleteBrandIds([]);
      setBrandDeleteMode(false);
      await onRefresh();
      await onRunDeleted();
      const failedText = failed.length ? `，失败 ${failed.length} 个：${failed.slice(0, 3).join("；")}` : "";
      setMessage(`已删除 ${deleted.length} 个品牌：清除 ${deletedRuns} 条抓取记录、${deletedProducts} 个商品、${deletedSnapshots} 条快照${failedText}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function completeKeywordDeletion() {
    if (busy) return;
    if (!keywordDeleteMode) {
      cancelEditingKeyword();
      setKeywordDeleteMode(true);
      setPendingDeleteKeywordIds([]);
      setMessage("请选择要删除的关键词，然后点击完成删除。");
      return;
    }

    if (pendingDeleteKeywords.length === 0) {
      setKeywordDeleteMode(false);
      setMessage("");
      return;
    }

    const preview = pendingDeleteKeywords
      .slice(0, 8)
      .map((category) => category.name)
      .join("、");
    const extra = pendingDeleteKeywords.length > 8 ? ` 等 ${pendingDeleteKeywords.length} 个关键词` : "";
    const confirmed = window.confirm(`确认删除 ${preview}${extra}？分析页和抓取关键词都会同步移除。`);
    if (!confirmed) return;

    setBusy(true);
    setMessage("");
    const deleted: string[] = [];
    const failed: string[] = [];
    try {
      for (const category of pendingDeleteKeywords) {
        try {
          const result = await api.deleteCategory(category.id);
          deleted.push(result.categoryName);
        } catch (error) {
          failed.push(`${category.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const deletedIds = new Set(pendingDeleteKeywords.filter((category) => deleted.includes(category.name)).map((category) => category.id));
      setSelectedKeywordIds((current) => current.filter((id) => !deletedIds.has(id)));
      setPendingDeleteKeywordIds([]);
      setKeywordDeleteMode(false);
      await onRefresh();
      const failedText = failed.length ? `，失败 ${failed.length} 个：${failed.slice(0, 3).join("；")}` : "";
      setMessage(`已删除 ${deleted.length} 个关键词${failedText}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function runCrawl() {
    const tasks = crawlTasks;
    if (!tasks.length) {
      setMessage("请至少选择关键词，或勾选非蓝色品牌。");
      return;
    }
    const totalTasks = tasks.length;
    const regionText = countryLabel(crawlRegion);
    setBusy(true);
    setMessage(`正在抓取${regionText} Google Shopping：${crawlSummary || `${totalTasks} 个任务`}，0/${totalTasks}`);
    let completed = 0;
    let totalFound = 0;
    let totalSaved = 0;
    let adsSkipped = 0;
    const failed: string[] = [];
    let stopped = false;
    try {
      for (const task of tasks) {
        if (stopped) break;
        setMessage(`正在抓取 ${regionText} / ${task.label}：${completed + 1}/${totalTasks}`);
        try {
          const result = await api.crawl({
            brandId: task.brandId,
            productCategory: crawlProductCategory,
            pages,
            region: crawlRegion,
            query: task.query,
            serpApiKey: selectedSerpApiKey?.key,
            serpApiKeys: uniqueKeywords([
              selectedSerpApiKey?.key ?? "",
              ...serpApiKeys.map((item) => item.key)
            ])
          });
          totalFound += result.totalFound;
          totalSaved += result.totalSaved;
          adsSkipped += result.adsSkipped;
        } catch (error) {
          failed.push(`${task.label}: ${error instanceof Error ? error.message : String(error)}`);
          if (isAntiBotError(error)) stopped = true;
        } finally {
          completed += 1;
          await onCrawlStarted();
        }
        if (stopped) break;
        if (completed < totalTasks) {
          setMessage(`等待 Google 冷却：已完成 ${completed}/${totalTasks}`);
          await wait(BATCH_CRAWL_DELAY_MS);
        }
      }
      const failedText = failed.length ? `，失败 ${failed.length} 个：${failed.slice(0, 3).join("；")}` : "";
      const stoppedText = completed < totalTasks ? `，已暂停剩余 ${totalTasks - completed} 个任务` : "";
      setMessage(
        `抓取完成：成功 ${completed - failed.length}/${totalTasks} 个任务，发现 ${totalFound} 个商品，保存 ${totalSaved} 个，过滤广告 ${adsSkipped} 条${failedText}${stoppedText}`
      );
    } catch (error) {
      await onCrawlStarted();
      setMessage(`已完成 ${completed}/${totalTasks} 个任务；${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }

  async function removeRun(run: CrawlRun) {
    if (run.status === "running") return;
    const confirmed = window.confirm(`删除 ${run.brand_name} 在 ${fullDateTime(run.started_at)} 的抓取记录？这会同时删除这次抓取产生的商品快照，只存在于这次抓取的商品也会被清除。`);
    if (!confirmed) return;

    setBusy(true);
    setMessage("");
    try {
      const result = await api.deleteRun(run.id);
      await onRunDeleted();
      setMessage(`已删除抓取记录：清除 ${result.deletedSnapshots} 条快照，删除 ${result.deletedProducts} 个孤立商品`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function removeSelectedRuns() {
    const selectedRuns = runRows.filter((run) => selectedRunIdSet.has(run.id) && run.status !== "running");
    if (selectedRuns.length === 0) return;
    const preview = selectedRuns
      .slice(0, 6)
      .map((run) => `${run.brand_name} ${fullDateTime(run.started_at)}`)
      .join("、");
    const extra = selectedRuns.length > 6 ? ` 等 ${selectedRuns.length} 条` : "";
    const confirmed = window.confirm(`确认批量删除 ${preview}${extra}？这会同时删除对应快照，只存在于这些记录里的商品也会被清除。`);
    if (!confirmed) return;

    setBusy(true);
    setMessage("");
    let deletedSnapshots = 0;
    let deletedProducts = 0;
    const failed: string[] = [];
    try {
      for (const run of selectedRuns) {
        try {
          const result = await api.deleteRun(run.id);
          deletedSnapshots += result.deletedSnapshots;
          deletedProducts += result.deletedProducts;
        } catch (error) {
          failed.push(`${run.brand_name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      setSelectedRunIds([]);
      await onRunDeleted();
      const failedText = failed.length ? `，失败 ${failed.length} 条：${failed.slice(0, 3).join("；")}` : "";
      setMessage(`已删除 ${selectedRuns.length - failed.length}/${selectedRuns.length} 条抓取记录：清除 ${deletedSnapshots} 条快照，删除 ${deletedProducts} 个孤立商品${failedText}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function retrySelectedRuns() {
    if (selectedFailedRuns.length === 0) return;
    const preview = selectedFailedRuns
      .slice(0, 6)
      .map((run) => `${run.brand_name} / ${run.query}`)
      .join("、");
    const extra = selectedFailedRuns.length > 6 ? ` 等 ${selectedFailedRuns.length} 条` : "";
    const confirmed = window.confirm(`确认重新抓取 ${preview}${extra}？会新建抓取记录，旧失败记录会保留。`);
    if (!confirmed) return;

    setBusy(true);
    setMessage(`正在重新抓取失败记录：0/${selectedFailedRuns.length}`);
    let completed = 0;
    let totalFound = 0;
    let totalSaved = 0;
    let adsSkipped = 0;
    const failed: string[] = [];
    try {
      for (const run of selectedFailedRuns) {
        setMessage(`正在重新抓取 ${run.query}：${completed + 1}/${selectedFailedRuns.length}`);
        try {
          const result = await api.retryRun(run.id, {
            serpApiKey: selectedSerpApiKey?.key,
            serpApiKeys: uniqueKeywords([
              selectedSerpApiKey?.key ?? "",
              ...serpApiKeys.map((item) => item.key)
            ])
          });
          totalFound += result.totalFound;
          totalSaved += result.totalSaved;
          adsSkipped += result.adsSkipped;
        } catch (error) {
          failed.push(`${run.query}: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          completed += 1;
        }
        if (completed < selectedFailedRuns.length) {
          setMessage(`等待 Google 冷却：已完成 ${completed}/${selectedFailedRuns.length}`);
          await wait(BATCH_CRAWL_DELAY_MS);
        }
      }
      setSelectedRunIds([]);
      await onCrawlStarted();
      const failedText = failed.length ? `，失败 ${failed.length} 条：${failed.slice(0, 3).join("；")}` : "";
      setMessage(
        `重新抓取完成：成功 ${completed - failed.length}/${selectedFailedRuns.length} 条，发现 ${totalFound} 个商品，保存 ${totalSaved} 个，过滤广告 ${adsSkipped} 条${failedText}`
      );
    } catch (error) {
      await onCrawlStarted();
      setMessage(`已完成 ${completed}/${selectedFailedRuns.length} 条；${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }

  async function downloadDatabaseBackup() {
    setDatabaseBusy("backup");
    setMessage("");
    try {
      const result = await api.databaseBackup();
      saveBlob(result.blob, result.filename);
      setMessage("完整数据库备份已下载");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setDatabaseBusy(null);
    }
  }

  async function restoreDatabaseBackup() {
    if (!restoreFile) return;
    const confirmed = window.confirm(
      `确认用 ${restoreFile.name} 恢复完整数据库？当前商品、快照、品牌、关键词、抓取记录和 Key 配置都会被备份内容覆盖。`
    );
    if (!confirmed) return;

    setDatabaseBusy("restore");
    setMessage("");
    try {
      const result = await api.restoreDatabase(restoreFile);
      await onRefresh();
      await onRunDeleted();
      setRestoreFile(null);
      if (restoreInputRef.current) restoreInputRef.current.value = "";
      setMessage(
        `数据库已恢复：商品 ${plainNumber(result.current.counts.products)}，快照 ${plainNumber(result.current.counts.product_snapshots)}，恢复前备份 ${result.preRestoreBackup.filename}`
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setDatabaseBusy(null);
    }
  }

  return (
    <section className="settings-grid">
      <div className="section-panel" ref={crawlPanelRef}>
        <div className="section-head tight">
          <div>
            <span className="eyebrow"><RefreshCw size={14} /> 抓取</span>
            <h1>按品牌抓取 Google Shopping</h1>
          </div>
          <button className="secondary-button manage-library-button" type="button" onClick={() => setManagementOpen(true)}>
            <Database size={16} />
            管理关键词与品牌
          </button>
        </div>
        <div className="crawl-controls">
          <label className="input-shell">
            <span>类目</span>
            <select value={crawlProductCategory} onChange={(event) => setCrawlProductCategory(event.target.value as ProductCategoryKey)} disabled={busy}>
              {PRODUCT_CATEGORY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="input-shell">
            <span>国家</span>
            <select value={crawlRegion} onChange={(event) => setCrawlRegion(event.target.value as "US" | "AU")} disabled={busy}>
              {COUNTRY_OPTIONS.filter((option) => option.value).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.crawlLabel}
                </option>
              ))}
            </select>
          </label>
          <label className="input-shell">
            <span>范围</span>
            <select value={pages} onChange={(event) => setPages(Number(event.target.value))} disabled={busy}>
              <option value={0}>全部分页</option>
              <option value={1}>仅 1 页</option>
              <option value={3}>最多 3 页</option>
              <option value={5}>最多 5 页</option>
              <option value={10}>最多 10 页</option>
              <option value={20}>最多 20 页</option>
              <option value={50}>最多 50 页</option>
              <option value={100}>最多 100 页</option>
            </select>
          </label>
          <div className="crawl-rule-summary">
            <span>规则任务</span>
            <strong>{plainNumber(crawlTasks.length)}</strong>
            <small>{crawlSummary || "暂无可执行任务"}</small>
          </div>
          <button className="primary-button" type="button" onClick={runCrawl} disabled={busy || crawlTasks.length === 0}>
            <RefreshCw size={16} className={busy ? "spin" : ""} />
            开始抓取 ({crawlTasks.length})
          </button>
          <div className="serpapi-key-panel">
            <div className="keyword-panel-head">
              <div>
                <strong>SerpApi Key</strong>
                <span>选择本次抓取使用的 key；备注和隐藏状态会保存到本地库。</span>
              </div>
              <b>{serpApiKeys.length} 个 Key</b>
            </div>
            <div className="serpapi-key-list">
              {serpApiKeys.map((item) => (
                <div className={`serpapi-key-row ${selectedSerpApiKeyId === item.id ? "selected" : ""}`} key={item.id}>
                  <label>
                    <input
                      type="radio"
                      name="serpapi-key"
                      checked={selectedSerpApiKeyId === item.id}
                      onChange={() => setSelectedSerpApiKeyId(item.id)}
                      disabled={busy}
                    />
                    <code>{item.key}</code>
                  </label>
                  <input
                    value={item.note}
                    onChange={(event) => updateSerpApiKeyNote(item.id, event.target.value)}
                    onBlur={() => persistSerpApiKeyNote(item)}
                    placeholder="备注"
                    disabled={busy}
                  />
                  <button type="button" onClick={() => removeSerpApiKey(item.id)} disabled={busy} title="删除 Key">
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
            <div className="serpapi-key-add">
              <input
                value={newSerpApiKey}
                onChange={(event) => setNewSerpApiKey(event.target.value)}
                placeholder="输入新的 SerpApi Key"
                disabled={busy}
              />
              <input
                value={newSerpApiKeyNote}
                onChange={(event) => setNewSerpApiKeyNote(event.target.value)}
                placeholder="备注"
                disabled={busy}
              />
              <button type="button" onClick={addSerpApiKey} disabled={busy || !newSerpApiKey.trim()}>
                <Plus size={15} />
                添加 Key
              </button>
            </div>
          </div>
        </div>
        {message && <div className="message-line">{message}</div>}
      </div>

      <div className="section-panel selection-panel" style={selectionPanelStyle}>
        <div className="section-head tight">
          <div>
            <span className="eyebrow"><Filter size={14} /> 选择</span>
            <h2>选择关键词与品牌</h2>
          </div>
        </div>
        <div className="selection-grid">
          <div className="keyword-panel">
            <div className="keyword-panel-head">
              <div>
                <strong>关键词</strong>
                <span>{productCategoryLabel(crawlProductCategory)} 关键词；点击管理按钮可以编辑和删除。</span>
              </div>
              <b>{selectedKeywordCategories.length}/{visibleCategories.length}</b>
            </div>
            <label className="check-row keyword-all-toggle">
              <input
                type="checkbox"
                checked={allKeywordsSelected}
                onChange={(event) => toggleAllKeywords(event.target.checked)}
                disabled={busy || visibleCategories.length === 0}
              />
              <span>全选关键词</span>
            </label>
            <div className="keyword-check-grid">
              {(["blue", "plain"] as KeywordGroup[]).map((group) => {
                const groupedCategories = visibleCategories.filter((category) => categoryGroup(category) === group);
                return (
                  <div className="keyword-check-section" key={group}>
                    <div className="keyword-check-section-title">
                      <span className={`group-badge ${group}`}>{keywordGroupLabel(group)}</span>
                      <b>{groupedCategories.filter((category) => selectedKeywordIdSet.has(category.id)).length}/{groupedCategories.length}</b>
                    </div>
                    <div className="keyword-check-wrap">
                      {groupedCategories.map((category) => (
                        <label className={`keyword-check ${group}`} key={category.id}>
                          <input
                            type="checkbox"
                            checked={selectedKeywordIdSet.has(category.id)}
                            onChange={(event) => toggleCrawlKeyword(category.id, event.target.checked)}
                            disabled={busy}
                          />
                          <span>{category.name}</span>
                        </label>
                      ))}
                      {groupedCategories.length === 0 && <div className="keyword-empty">暂无{keywordGroupLabel(group)}</div>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="brand-picker">
            <div className="brand-picker-head">
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={allBrandsSelected}
                  onChange={(event) => toggleAllBrands(event.target.checked)}
                  disabled={busy}
                />
                <span>全选品牌</span>
              </label>
              <div className="brand-pick-count">
                <span>前</span>
                <input
                  inputMode="numeric"
                  value={brandPickCount}
                  onChange={(event) => setBrandPickCount(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") selectFirstBrands();
                  }}
                  disabled={busy}
                  aria-label="勾选前多少个品牌"
                />
                <button type="button" onClick={selectFirstBrands} disabled={busy}>
                  勾选
                </button>
              </div>
              <span className="brand-selection-count">{selectedBrands.length}/{brands.length}</span>
            </div>
            <div className="brand-check-sections">
              {(["blue", "plain"] as KeywordGroup[]).map((group) => {
                const groupedBrands = brands.filter((brand) => brandGroup(brand) === group);
                return (
                  <div className="keyword-check-section" key={group}>
                    <div className="keyword-check-section-title">
                      <span className={`group-badge ${group}`}>{brandGroupLabel(group)}</span>
                      <b>{groupedBrands.filter((brand) => selectedBrandIdSet.has(brand.id)).length}/{groupedBrands.length}</b>
                    </div>
                    <div className="brand-check-grid">
                      {groupedBrands.map((brand) => (
                        <label className={`brand-check ${group}`} key={brand.id}>
                          <input
                            type="checkbox"
                            checked={selectedBrandIdSet.has(brand.id)}
                            onChange={(event) => toggleBrand(brand.id, event.target.checked)}
                            disabled={busy}
                          />
                          <span>{brand.name}</span>
                        </label>
                      ))}
                      {groupedBrands.length === 0 && <div className="keyword-empty">暂无{brandGroupLabel(group)}</div>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <div className="section-panel database-panel">
        <div className="section-head tight">
          <div>
            <span className="eyebrow"><Database size={14} /> 数据库</span>
            <h2>完整备份与恢复</h2>
          </div>
          <button
            className="secondary-button"
            type="button"
            onClick={downloadDatabaseBackup}
            disabled={busy || databaseBusy !== null}
          >
            {databaseBusy === "backup" ? <RefreshCw size={15} className="spin" /> : <Download size={15} />}
            下载完整备份
          </button>
        </div>
        <div className="database-actions">
          <label className="database-file-shell">
            <span>恢复文件</span>
            <input
              ref={restoreInputRef}
              type="file"
              accept=".sqlite,.db,application/x-sqlite3,application/vnd.sqlite3"
              onChange={(event) => setRestoreFile(event.target.files?.[0] ?? null)}
              disabled={busy || databaseBusy !== null}
            />
          </label>
          <button
            className="secondary-button danger-button"
            type="button"
            onClick={restoreDatabaseBackup}
            disabled={busy || databaseBusy !== null || !restoreFile}
          >
            {databaseBusy === "restore" ? <RefreshCw size={15} className="spin" /> : <Upload size={15} />}
            恢复数据库
          </button>
          <div className="database-note">
            <strong>{restoreFile ? restoreFile.name : "未选择备份文件"}</strong>
            <span>备份包含商品、快照、品牌、关键词、抓取记录、分析设置和 Key 配置。</span>
          </div>
        </div>
      </div>

      <div className="section-panel runs-panel">
        <div className="section-head tight">
          <div>
            <span className="eyebrow"><History size={14} /> 历史</span>
            <h2>抓取运行记录</h2>
          </div>
          <div className="run-history-actions">
            <span>共 {plainNumber(runs?.total ?? 0)} 条</span>
            <button
              className="secondary-button"
              type="button"
              onClick={retrySelectedRuns}
              disabled={busy || selectedFailedRuns.length === 0}
            >
              <RefreshCw size={15} className={busy ? "spin" : ""} />
              重新抓取失败{selectedFailedRuns.length ? ` (${selectedFailedRuns.length})` : ""}
            </button>
            <button
              className="secondary-button danger-button"
              type="button"
              onClick={removeSelectedRuns}
              disabled={busy || selectedRunIds.length === 0}
            >
              <Trash2 size={15} />
              批量删除{selectedRunIds.length ? ` (${selectedRunIds.length})` : ""}
            </button>
          </div>
        </div>
        <div className="table-wrap small">
          <table className="runs-table">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    checked={allPageRunsSelected}
                    onChange={(event) => togglePageRuns(event.target.checked)}
                    disabled={busy || deletableRunRows.length === 0}
                    aria-label="选择当前页抓取记录"
                  />
                </th>
                <th>时间</th>
                <th>类目</th>
                <th>国家</th>
                <th>品牌</th>
                <th>搜索词</th>
                <th>Provider</th>
                <th>状态</th>
                <th>原始</th>
                <th>匹配</th>
                <th>保存</th>
                <th>广告过滤</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {runRows.map((run) => (
                <tr key={run.id}>
                  <td>
                    <input
                      type="checkbox"
                      checked={selectedRunIdSet.has(run.id)}
                      onChange={(event) => toggleRun(run.id, event.target.checked)}
                      disabled={busy || run.status === "running"}
                      aria-label={`选择 ${run.brand_name} 的抓取记录`}
                    />
                  </td>
                  <td>{fullDateTime(run.started_at)}</td>
                  <td>{productCategoryLabel(run.product_category ?? run.productCategory)}</td>
                  <td>{countryLabel(run.region)}</td>
                  <td>{run.brand_name}</td>
                  <td>
                    <span className="run-query-tooltip">
                      <code>{run.query}</code>
                      <span>{run.query}</span>
                    </span>
                  </td>
                  <td>{run.provider}</td>
                  <td><span className={`status ${run.status}`}>{statusText(run.status)}</span></td>
                  <td>{plainNumber(run.raw_count)}</td>
                  <td>{plainNumber(run.total_found)}</td>
                  <td>{plainNumber(run.total_saved)}</td>
                  <td>{plainNumber(run.ads_skipped)}</td>
                  <td>
                    <button
                      className="icon-button danger"
                      type="button"
                      onClick={() => removeRun(run)}
                      disabled={busy || run.status === "running"}
                      aria-label="删除抓取记录"
                      title="删除抓取记录和本次数据"
                    >
                      <Trash2 size={15} />
                    </button>
                  </td>
                </tr>
              ))}
              {runRows.length === 0 && (
                <tr>
                  <td colSpan={13}>
                    <div className="table-empty">还没有抓取运行记录</div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {runs && (
          <Pagination
            total={runs.total}
            page={runPage}
            pageSize={runs.pageSize || runPageSize}
            itemLabel="条记录"
            onPageChange={onRunPageChange}
            onPageSizeChange={onRunPageSizeChange}
          />
        )}
      </div>

      {managementOpen && createPortal(
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setManagementOpen(false);
            }
          }}
        >
          <section className="management-modal" role="dialog" aria-modal="true" aria-label="管理关键词与品牌">
            <div className="management-modal-head">
              <div>
                <span className="eyebrow"><Database size={14} /> 管理</span>
                <h2>管理关键词与品牌</h2>
              </div>
              <button className="icon-button" type="button" onClick={() => setManagementOpen(false)} aria-label="关闭管理窗口" title="关闭">
                <X size={18} />
              </button>
            </div>
            <div className="management-modal-body">
              <div className="library-list-grid modal-library-grid">
          <section className="library-list-block">
            <div className="library-list-head">
              <div>
                <strong>品牌</strong>
                <span>{brands.length} 个</span>
              </div>
              <button
                className={`secondary-button ${brandDeleteMode ? "danger-button" : ""}`}
                type="button"
                onClick={completeBrandDeletion}
                disabled={busy || brands.length === 0}
              >
                <Trash2 size={15} />
                {brandDeleteMode ? `完成删除${pendingDeleteBrands.length ? ` (${pendingDeleteBrands.length})` : ""}` : "删除品牌"}
              </button>
            </div>
            <details className="collapsible-panel inline-add-panel">
              <summary>
                <span><Plus size={14} /> 添加品牌</span>
                <b>{brands.length}</b>
              </summary>
              <form onSubmit={submitBrand}>
                <div className="form-grid three">
                  <label className="input-shell">
                    <span>品牌名</span>
                    <input value={brandName} onChange={(event) => setBrandName(event.target.value)} placeholder="Brilliant Earth" />
                  </label>
                  <label className="input-shell">
                    <span>品牌搜索词</span>
                    <input value={brandQuery} onChange={(event) => setBrandQuery(event.target.value)} placeholder="默认同品牌名" />
                  </label>
                  <label className="input-shell">
                    <span>分组</span>
                    <select value={newBrandGroup} onChange={(event) => setNewBrandGroup(event.target.value as KeywordGroup)}>
                      <option value="blue">蓝色品牌</option>
                      <option value="plain">非蓝品牌</option>
                    </select>
                  </label>
                </div>
                <div className="brand-action-row">
                  <button className="secondary-button" type="submit" disabled={busy || !brandName.trim()}>
                    <Plus size={16} />
                    添加品牌
                  </button>
                </div>
              </form>
            </details>
            <div className="pill-list compact-list">
              {brands.map((brand) => (
                editingBrandId === brand.id ? (
                  <span className="brand-edit-inline" key={brand.id}>
                    <input
                      value={editingBrandName}
                      onChange={(event) => setEditingBrandName(event.target.value)}
                      disabled={busy}
                      aria-label="品牌名"
                    />
                    <input
                      value={editingBrandQuery}
                      onChange={(event) => setEditingBrandQuery(event.target.value)}
                      disabled={busy}
                      aria-label="品牌搜索词"
                    />
                    <select value={editingBrandGroup} onChange={(event) => setEditingBrandGroup(event.target.value as KeywordGroup)} disabled={busy}>
                      <option value="blue">蓝色</option>
                      <option value="plain">非蓝</option>
                    </select>
                    <button type="button" onClick={saveBrandEdit} disabled={busy || !editingBrandName.trim()} title="保存品牌">
                      <Save size={13} />
                    </button>
                    <button type="button" onClick={cancelEditingBrand} disabled={busy} title="取消编辑">
                      <X size={13} />
                    </button>
                  </span>
                ) : (
                  <span className={`pill ${brandGroup(brand)} ${brandDeleteMode ? "removable" : "editable"} ${pendingDeleteBrandIdSet.has(brand.id) ? "pending-delete" : ""}`} key={brand.id}>
                    {brand.name}
                    <small>{brandGroup(brand) === "blue" ? "蓝" : "非蓝"}</small>
                    {brandDeleteMode ? (
                      <button
                        type="button"
                        onClick={() => togglePendingBrandDelete(brand.id)}
                        disabled={busy}
                        aria-label={`标记删除品牌 ${brand.name}`}
                        title={pendingDeleteBrandIdSet.has(brand.id) ? "取消删除" : "标记删除"}
                      >
                        <Trash2 size={12} />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => startEditingBrand(brand)}
                        disabled={busy}
                        aria-label={`编辑品牌 ${brand.name}`}
                        title="编辑品牌"
                      >
                        <Pencil size={12} />
                      </button>
                    )}
                  </span>
                )
              ))}
            </div>
          </section>

          <section className="library-list-block">
            <div className="library-list-head">
              <div>
                <strong>关键词</strong>
                <span>{productCategoryLabel(crawlProductCategory)} · {visibleCategories.length} 个</span>
              </div>
              <button
                className={`secondary-button ${keywordDeleteMode ? "danger-button" : ""}`}
                type="button"
                onClick={completeKeywordDeletion}
                disabled={busy || visibleCategories.length === 0}
              >
                <Trash2 size={15} />
                {keywordDeleteMode ? `完成删除${pendingDeleteKeywords.length ? ` (${pendingDeleteKeywords.length})` : ""}` : "删除关键词"}
              </button>
            </div>
            <details className="collapsible-panel inline-add-panel">
              <summary>
                <span><Sparkles size={14} /> 添加关键词</span>
                <b>{visibleCategories.length}</b>
              </summary>
              <form onSubmit={submitKeyword}>
                <div className="form-grid three">
                  <label className="input-shell">
                    <span>关键词</span>
                    <input value={keywordName} onChange={(event) => setKeywordName(event.target.value)} placeholder="diamond engagement ring" />
                  </label>
                  <label className="input-shell">
                    <span>美国搜索量</span>
                    <input inputMode="numeric" value={keywordVolume} onChange={(event) => setKeywordVolume(event.target.value)} placeholder="0" />
                  </label>
                  <label className="input-shell">
                    <span>否定词</span>
                    <input value={keywordNegativeTerms} onChange={(event) => setKeywordNegativeTerms(event.target.value)} placeholder="wedding band, loose diamond" />
                  </label>
                  <label className="input-shell">
                    <span>分组</span>
                    <select value={newKeywordGroup} onChange={(event) => setNewKeywordGroup(event.target.value as KeywordGroup)}>
                      <option value="blue">蓝色关键词</option>
                      <option value="plain">普通类目词</option>
                    </select>
                  </label>
                </div>
                <div className="brand-action-row">
                  <button className="secondary-button" type="submit" disabled={busy || !keywordName.trim()}>
                    <Plus size={16} />
                    添加关键词
                  </button>
                </div>
              </form>
            </details>
            <div className="pill-list compact-list">
              {visibleCategories.map((category) => (
                editingKeywordId === category.id ? (
                  <span className="brand-edit-inline keyword-edit-inline" key={category.id}>
                    <input
                      value={editingKeywordName}
                      onChange={(event) => setEditingKeywordName(event.target.value)}
                      disabled={busy}
                      aria-label="关键词"
                    />
                    <input
                      inputMode="numeric"
                      value={editingKeywordVolume}
                      onChange={(event) => setEditingKeywordVolume(event.target.value)}
                      disabled={busy}
                      aria-label="美国搜索量"
                    />
                    <input
                      value={editingKeywordNegativeTerms}
                      onChange={(event) => setEditingKeywordNegativeTerms(event.target.value)}
                      disabled={busy}
                      aria-label="否定词"
                      placeholder="否定词"
                    />
                    <select value={editingKeywordGroup} onChange={(event) => setEditingKeywordGroup(event.target.value as KeywordGroup)} disabled={busy}>
                      <option value="blue">蓝色</option>
                      <option value="plain">普通</option>
                    </select>
                    <button type="button" onClick={saveKeywordEdit} disabled={busy || !editingKeywordName.trim()} title="保存关键词">
                      <Save size={13} />
                    </button>
                    <button type="button" onClick={cancelEditingKeyword} disabled={busy} title="取消编辑">
                      <X size={13} />
                    </button>
                  </span>
                ) : (
                  <span
                    className={`pill keyword-pill ${categoryGroup(category)} ${keywordDeleteMode ? "removable" : "editable"} ${pendingDeleteKeywordIdSet.has(category.id) ? "pending-delete" : ""}`}
                    key={category.id}
                  >
                    {category.name}
                    <em>{plainNumber(categoryVolume(category))}</em>
                    <small>{categoryGroup(category) === "blue" ? "蓝" : "普"}</small>
                    {keywordDeleteMode ? (
                      <button
                        type="button"
                        onClick={() => togglePendingKeywordDelete(category.id)}
                        disabled={busy}
                        aria-label={`标记删除关键词 ${category.name}`}
                        title={pendingDeleteKeywordIdSet.has(category.id) ? "取消删除" : "标记删除"}
                      >
                        <Trash2 size={12} />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => startEditingKeyword(category)}
                        disabled={busy}
                        aria-label={`编辑关键词 ${category.name}`}
                        title="编辑关键词"
                      >
                        <Pencil size={12} />
                      </button>
                    )}
                  </span>
                )
              ))}
            </div>
          </section>
              </div>
            </div>
          </section>
        </div>,
        document.body
      )}
    </section>
  );
}

function CategoryManagementView({
  categories,
  analysisSettings,
  onRefresh
}: {
  categories: Category[];
  analysisSettings: AnalysisSettings | null;
  onRefresh: () => Promise<void>;
}) {
  const [productCategory, setProductCategory] = useState<ProductCategoryKey>("engagement_ring");
  const [name, setName] = useState("");
  const [semrushVolume, setSemrushVolume] = useState("");
  const [synonyms, setSynonyms] = useState("");
  const [negativeTerms, setNegativeTerms] = useState("");
  const [keywordGroup, setKeywordGroup] = useState<KeywordGroup>("plain");
  const [priceMin, setPriceMin] = useState("");
  const [priceMax, setPriceMax] = useState("");
  const [editingCategoryId, setEditingCategoryId] = useState<number | null>(null);
  const [editingCategoryName, setEditingCategoryName] = useState("");
  const [editingCategoryVolume, setEditingCategoryVolume] = useState("");
  const [editingCategorySynonyms, setEditingCategorySynonyms] = useState("");
  const [editingCategoryNegativeTerms, setEditingCategoryNegativeTerms] = useState("");
  const [editingCategoryGroup, setEditingCategoryGroup] = useState<KeywordGroup>("plain");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const visibleCategories = useMemo(
    () => categories.filter((category) => categoryProductCategory(category) === productCategory),
    [categories, productCategory]
  );

  useEffect(() => {
    if (!analysisSettings) return;
    setPriceMin(String(analysisSettings.priceMin));
    setPriceMax(String(analysisSettings.priceMax));
  }, [analysisSettings]);

  async function submitCategory(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      await api.createCategory({
        productCategory,
        name,
        semrushVolume: Number(semrushVolume),
        synonyms,
        negativeTerms,
        keywordGroup
      });
      setName("");
      setSemrushVolume("");
      setSynonyms("");
      setNegativeTerms("");
      setKeywordGroup("plain");
      await onRefresh();
      setMessage("分析设置已添加");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function submitAnalysisSettings(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      await api.updateAnalysisSettings({
        priceMin: Number(priceMin),
        priceMax: Number(priceMax)
      });
      await onRefresh();
      setMessage("价格去极值设置已保存");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  function startEditingCategory(category: Category) {
    setEditingCategoryId(category.id);
    setEditingCategoryName(category.name);
    setEditingCategoryVolume(String(categoryVolume(category)));
    setEditingCategorySynonyms(category.synonyms.join(", "));
    setEditingCategoryNegativeTerms(categoryNegativeTerms(category).join(", "));
    setEditingCategoryGroup(categoryGroup(category));
    setMessage("");
  }

  function cancelEditingCategory() {
    setEditingCategoryId(null);
    setEditingCategoryName("");
    setEditingCategoryVolume("");
    setEditingCategorySynonyms("");
    setEditingCategoryNegativeTerms("");
    setEditingCategoryGroup("plain");
  }

  async function submitCategoryEdit(event: FormEvent) {
    event.preventDefault();
    if (!editingCategoryId) return;
    setBusy(true);
    setMessage("");
    try {
      const currentCategory = categories.find((category) => category.id === editingCategoryId);
      const updated = await api.updateCategory(editingCategoryId, {
        productCategory: currentCategory ? categoryProductCategory(currentCategory) : productCategory,
        name: editingCategoryName,
        semrushVolume: Number(editingCategoryVolume),
        synonyms: editingCategorySynonyms,
        negativeTerms: editingCategoryNegativeTerms,
        keywordGroup: editingCategoryGroup
      });
      cancelEditingCategory();
      await onRefresh();
      setMessage(`已更新分析设置 ${updated.name}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function removeCategory(category: Category) {
    if (busy) return;
    const confirmed = window.confirm(`删除分析设置 ${category.name}？分析页会同步移除这个稀缺系数。`);
    if (!confirmed) return;

    setBusy(true);
    setMessage("");
    try {
      const result = await api.deleteCategory(category.id);
      await onRefresh();
      setMessage(`已删除分析设置 ${result.categoryName}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="category-layout">
      <div className="category-sidebar">
        <form className="section-panel category-form-panel" onSubmit={submitCategory}>
          <div className="section-head tight">
            <div>
              <span className="eyebrow"><Sparkles size={14} /> 分析输入</span>
              <h1>分析设置</h1>
            </div>
          </div>
          <div className="category-form-grid">
            <label className="input-shell">
              <span>类目</span>
              <select value={productCategory} onChange={(event) => setProductCategory(event.target.value as ProductCategoryKey)}>
                {PRODUCT_CATEGORY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="input-shell">
              <span>需求词</span>
              <input value={name} onChange={(event) => setName(event.target.value)} placeholder="engagement ring" />
            </label>
            <label className="input-shell">
              <span>美国搜索量</span>
              <input
                inputMode="numeric"
                value={semrushVolume}
                onChange={(event) => setSemrushVolume(event.target.value)}
                placeholder="1600000"
              />
            </label>
            <label className="input-shell">
              <span>匹配词</span>
              <input
                value={synonyms}
                onChange={(event) => setSynonyms(event.target.value)}
                placeholder="engagement rings, diamond engagement ring"
              />
            </label>
            <label className="input-shell">
              <span>否定词</span>
              <input
                value={negativeTerms}
                onChange={(event) => setNegativeTerms(event.target.value)}
                placeholder="wedding band, loose diamond"
              />
            </label>
            <label className="input-shell">
              <span>分组</span>
              <select value={keywordGroup} onChange={(event) => setKeywordGroup(event.target.value as KeywordGroup)}>
                <option value="blue">蓝色关键词</option>
                <option value="plain">普通类目词</option>
              </select>
            </label>
          </div>
          <button className="primary-button category-submit" type="submit" disabled={busy || !name.trim()}>
            <Plus size={16} />
            添加设置
          </button>
          {message && <div className="message-line">{message}</div>}
        </form>

        <form className="section-panel category-form-panel" onSubmit={submitAnalysisSettings}>
          <div className="section-head tight">
            <div>
              <span className="eyebrow"><SlidersHorizontal size={14} /> 价格</span>
              <h2>去极值设置</h2>
            </div>
          </div>
          <div className="category-form-grid two">
            <label className="input-shell">
              <span>低于</span>
              <input inputMode="numeric" value={priceMin} onChange={(event) => setPriceMin(event.target.value)} />
            </label>
            <label className="input-shell">
              <span>高于</span>
              <input inputMode="numeric" value={priceMax} onChange={(event) => setPriceMax(event.target.value)} />
            </label>
          </div>
          <button className="primary-button category-submit" type="submit" disabled={busy || !priceMin || !priceMax}>
            <SlidersHorizontal size={16} />
            保存价格设置
          </button>
        </form>
      </div>

      <div className="section-panel category-list-panel">
        <div className="section-head tight">
          <div>
            <span className="eyebrow"><BarChart3 size={14} /> 当前配置</span>
            <h2>{productCategoryLabel(productCategory)} 分析设置</h2>
          </div>
          <div className="head-stats">
            <Stat label="设置数" value={plainNumber(visibleCategories.length)} tone="amber" />
          </div>
        </div>
        {visibleCategories.length === 0 ? (
          <EmptyState title="还没有分析设置" detail="添加需求词、美国搜索量和匹配词后，分析页会计算稀缺系数。" />
        ) : (
          <div className="category-list">
            {visibleCategories.map((category) => (
              editingCategoryId === category.id ? (
                <form className="category-card editing" key={category.id} onSubmit={submitCategoryEdit}>
                  <div className="category-edit-form">
                    <label className="input-shell">
                      <span>需求词</span>
                      <input
                        value={editingCategoryName}
                        onChange={(event) => setEditingCategoryName(event.target.value)}
                        disabled={busy}
                      />
                    </label>
                    <label className="input-shell">
                      <span>美国搜索量</span>
                      <input
                        inputMode="numeric"
                        value={editingCategoryVolume}
                        onChange={(event) => setEditingCategoryVolume(event.target.value)}
                        disabled={busy}
                      />
                    </label>
                    <label className="input-shell full">
                      <span>匹配词</span>
                      <input
                        value={editingCategorySynonyms}
                        onChange={(event) => setEditingCategorySynonyms(event.target.value)}
                        disabled={busy}
                      />
                    </label>
                    <label className="input-shell full">
                      <span>否定词</span>
                      <input
                        value={editingCategoryNegativeTerms}
                        onChange={(event) => setEditingCategoryNegativeTerms(event.target.value)}
                        disabled={busy}
                      />
                    </label>
                    <label className="input-shell full">
                      <span>分组</span>
                      <select
                        value={editingCategoryGroup}
                        onChange={(event) => setEditingCategoryGroup(event.target.value as KeywordGroup)}
                        disabled={busy}
                      >
                        <option value="blue">蓝色关键词</option>
                        <option value="plain">普通类目词</option>
                      </select>
                    </label>
                  </div>
                  <div className="category-edit-actions">
                    <button className="secondary-button" type="submit" disabled={busy || !editingCategoryName.trim()}>
                      <Save size={15} />
                      保存
                    </button>
                    <button className="secondary-button" type="button" onClick={cancelEditingCategory} disabled={busy}>
                      <X size={15} />
                      取消
                    </button>
                  </div>
                </form>
              ) : (
                <div className="category-card" key={category.id}>
                  <div className="category-card-main">
                    <div className="category-title-row">
                      <strong>{category.name}</strong>
                      <span className={`group-badge ${categoryGroup(category)}`}>{groupLabel(categoryGroup(category))}</span>
                    </div>
                    <div className="category-chip-row">
                      <span>{category.name}</span>
                      {category.synonyms.map((term) => (
                        <span key={term}>{term}</span>
                      ))}
                    </div>
                    {categoryNegativeTerms(category).length > 0 && (
                      <div className="category-chip-row negative">
                        {categoryNegativeTerms(category).map((term) => (
                          <span key={term}>{term}</span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="category-meta">
                    <div>
                      <span>美国搜索量</span>
                      <strong>{plainNumber(categoryVolume(category))}</strong>
                    </div>
                    <div className="category-actions">
                      <button
                        className="icon-button"
                        type="button"
                        onClick={() => startEditingCategory(category)}
                        disabled={busy}
                        aria-label={`编辑分析设置 ${category.name}`}
                        title="编辑分析设置"
                      >
                        <Pencil size={15} />
                      </button>
                      <button
                        className="icon-button danger"
                        type="button"
                        onClick={() => removeCategory(category)}
                        disabled={busy}
                        aria-label={`删除分析设置 ${category.name}`}
                        title="删除分析设置"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>
                </div>
              )
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function analysisSortValue(row: AnalysisRow, key: AnalysisSortKey) {
  if (key === "name") return row.name;
  return row[key];
}

function compareAnalysisRows(left: AnalysisRow, right: AnalysisRow, key: AnalysisSortKey, order: SortOrder) {
  const leftValue = analysisSortValue(left, key);
  const rightValue = analysisSortValue(right, key);
  if (typeof leftValue === "string" || typeof rightValue === "string") {
    const compared = String(leftValue ?? "").localeCompare(String(rightValue ?? ""), "en", { sensitivity: "base" });
    return order === "asc" ? compared : -compared;
  }
  const leftMissing = leftValue === null || leftValue === undefined;
  const rightMissing = rightValue === null || rightValue === undefined;
  if (leftMissing && rightMissing) return 0;
  if (leftMissing) return 1;
  if (rightMissing) return -1;
  const compared = Number(leftValue) - Number(rightValue);
  return order === "asc" ? compared : -compared;
}

function analysisDisplayName(row: AnalysisRow) {
  return row.name;
}

function AnalysisView({
  brands,
  analysis,
  analysisSettings,
  analysisProductCategory,
  analysisBrands,
  analysisRegion,
  onAnalysisProductCategoryChange,
  onAnalysisBrandsChange,
  onAnalysisRegionChange,
  selectedCategory,
  setSelectedCategory,
  matches,
  matchPage,
  matchPageSize,
  matchFilters,
  onMatchFiltersChange,
  onMatchPageChange,
  onMatchPageSizeChange,
  selectedProduct,
  productDetail,
  onSelectProduct,
  onCloseProductDetail
}: {
  brands: Brand[];
  analysis: AnalysisRow[];
  analysisSettings: AnalysisSettings | null;
  analysisProductCategory: ProductCategoryKey;
  analysisBrands: string[];
  analysisRegion: CountryCode;
  onAnalysisProductCategoryChange: (productCategory: ProductCategoryKey) => void;
  onAnalysisBrandsChange: (brands: string[]) => void;
  onAnalysisRegionChange: (region: CountryCode) => void;
  selectedCategory: AnalysisRow | null;
  setSelectedCategory: (row: AnalysisRow) => void;
  matches: MatchResponse | null;
  matchPage: number;
  matchPageSize: number;
  matchFilters: ProductFilters;
  onMatchFiltersChange: (filters: ProductFilters) => void;
  onMatchPageChange: (page: number) => void;
  onMatchPageSizeChange: (pageSize: number) => void;
  selectedProduct: Product | null;
  productDetail: ProductDetailResponse | null;
  onSelectProduct: (product: Product) => void;
  onCloseProductDetail: () => void;
}) {
  const [analysisSortKey, setAnalysisSortKey] = useState<AnalysisSortKey>("scarcityCoefficient");
  const [analysisSortOrder, setAnalysisSortOrder] = useState<SortOrder>("desc");
  const sortedAnalysis = useMemo(
    () => analysis.slice().sort((a, b) => compareAnalysisRows(a, b, analysisSortKey, analysisSortOrder)),
    [analysis, analysisSortKey, analysisSortOrder]
  );
  const brandScope =
    analysisBrands.length === 0
      ? "全部品牌"
      : analysisBrands.length === 1
        ? analysisBrands[0]
        : `已选 ${analysisBrands.length} 个品牌`;
  const scopeLabel = `${productCategoryLabel(analysisProductCategory)} / ${brandScope} / ${countryLabel(analysisRegion)}`;
  const priceMin = analysisSettings?.priceMin ?? 200;
  const priceMax = analysisSettings?.priceMax ?? 10000;

  return (
    <section className="analysis-layout">
      <div className="section-panel analysis-list">
        <div className="analysis-panel-top">
          <div className="section-head">
            <div>
              <span className="eyebrow"><BarChart3 size={14} /> 分析</span>
              <h1>供应稀缺系数</h1>
            </div>
          </div>
          <div className="analysis-scope-controls">
            <label className="input-shell">
              <span>类目</span>
              <select value={analysisProductCategory} onChange={(event) => onAnalysisProductCategoryChange(event.target.value as ProductCategoryKey)}>
                {PRODUCT_CATEGORY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <BrandMultiFilter brands={brands} selectedBrands={analysisBrands} onChange={onAnalysisBrandsChange} />
            <label className="input-shell">
              <span>国家</span>
              <select value={analysisRegion} onChange={(event) => onAnalysisRegionChange(event.target.value as CountryCode)}>
                {COUNTRY_OPTIONS.map((option) => (
                  <option key={option.value || "all"} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="analysis-sort-controls">
            <label className="input-shell">
              <span>排序</span>
              <select value={analysisSortKey} onChange={(event) => setAnalysisSortKey(event.target.value as AnalysisSortKey)}>
                {ANALYSIS_SORT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="input-shell">
              <span>顺序</span>
              <select value={analysisSortOrder} onChange={(event) => setAnalysisSortOrder(event.target.value as SortOrder)}>
                <option value="desc">从高到低</option>
                <option value="asc">从低到高</option>
              </select>
            </label>
          </div>
          <div className="formula-line">
            {scopeLabel} · SEMrush 搜索量 / 标题精准匹配款式数 · 价格统计剔除低于 {plainNumber(priceMin)} 和高于 {plainNumber(priceMax)}
          </div>
        </div>
        <div className="analysis-scroll">
          {sortedAnalysis.length === 0 ? (
            <EmptyState title="还没有分析设置" detail="在分析设置页添加需求词、匹配词和美国搜索量后，这里会计算稀缺系数。" />
          ) : (
            <div className="analysis-cards">
              {sortedAnalysis.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  className={`analysis-card ${selectedCategory?.id === row.id ? "selected" : ""}`}
                  onClick={() => setSelectedCategory(row)}
                >
                  <div className="analysis-card-top">
                    <div className="analysis-card-copy">
                    <strong>{analysisDisplayName(row)}</strong>
                      <div className="analysis-term-chips">
                        {row.terms.map((term) => (
                          <span key={term}>{term}</span>
                        ))}
                      </div>
                    </div>
                    <div className="scarcity-badge">
                      <span>稀缺系数</span>
                      <strong>{row.scarcityCoefficient === null ? "-" : compactNumber(row.scarcityCoefficient)}</strong>
                    </div>
                  </div>
                  <div className="analysis-metrics">
                    <div className="metric-tile">
                      <span>SEMrush</span>
                      <strong>{compactNumber(row.semrushVolume)}</strong>
                    </div>
                    <div className="metric-tile">
                      <span>匹配款式</span>
                      <strong>{plainNumber(row.matchedCount)}</strong>
                    </div>
                    <div className="metric-tile">
                      <span>去极值均价</span>
                      <strong>{money(row.avgPrice)}</strong>
                    </div>
                    <div className="metric-tile">
                      <span>中位价</span>
                      <strong>{money(row.medianPrice)}</strong>
                    </div>
                    {row.priceOutlierCount > 0 && (
                      <div className="metric-tile warning">
                        <span>异常价</span>
                        <strong>{plainNumber(row.priceOutlierCount)}</strong>
                      </div>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className={`analysis-match-area ${selectedProduct ? "has-detail" : ""}`}>
        <div className="section-panel match-panel">
          <div className="match-panel-top">
            <div className="section-head">
              <div>
                <span className="eyebrow"><Filter size={14} /> 匹配明细</span>
                <h2>{selectedCategory ? analysisDisplayName(selectedCategory) : "选择一个分析设置"}</h2>
              </div>
              <div className="head-stats">
                <Stat label="匹配商品" value={plainNumber(matches?.total ?? 0)} tone="amber" />
              </div>
            </div>
            {selectedCategory && (
              <FilterBar filters={matchFilters} onChange={onMatchFiltersChange} brands={brands} compact hideBrand hideProductCategory hideRegion />
            )}
          </div>
          {selectedCategory ? (
            <div className="match-scroll">
              <ProductTable products={matches?.rows ?? []} onSelect={onSelectProduct} selectedId={selectedProduct?.id} />
              {matches && (
                <Pagination
                  total={matches.total}
                  page={matchPage}
                  pageSize={matches.pageSize || matchPageSize}
                  itemLabel="个匹配商品"
                  onPageChange={onMatchPageChange}
                  onPageSizeChange={onMatchPageSizeChange}
                />
              )}
            </div>
          ) : (
            <div className="match-scroll">
              <EmptyState title="等待选择分析设置" detail="点击左侧某个分析设置后，可以查看匹配上的商品并继续筛选排序。" />
            </div>
          )}
        </div>
        {selectedProduct && <ProductDetail detail={productDetail} onClose={onCloseProductDetail} />}
      </div>
    </section>
  );
}

export default function App() {
  const [view, setView] = useState<View>("products");
  const [brands, setBrands] = useState<Brand[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [runs, setRuns] = useState<RunListResponse | null>(null);
  const [runPage, setRunPage] = useState(1);
  const [runPageSize, setRunPageSize] = useState(DEFAULT_RUN_PAGE_SIZE);
  const [products, setProducts] = useState<ProductListResponse | null>(null);
  const [productFilters, setProductFilters] = useState<ProductFilters>(defaultFilters);
  const [productPage, setProductPage] = useState(1);
  const [productPageSize, setProductPageSize] = useState(DEFAULT_PRODUCT_PAGE_SIZE);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [productDetail, setProductDetail] = useState<ProductDetailResponse | null>(null);
  const [exportingProducts, setExportingProducts] = useState(false);
  const [analysisSettings, setAnalysisSettings] = useState<AnalysisSettings | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisRow[]>([]);
  const [analysisProductCategory, setAnalysisProductCategory] = useState<ProductCategoryKey>("engagement_ring");
  const [analysisBrands, setAnalysisBrands] = useState<string[]>([]);
  const [analysisRegion, setAnalysisRegion] = useState<CountryCode>("US");
  const [selectedCategory, setSelectedCategory] = useState<AnalysisRow | null>(null);
  const [matches, setMatches] = useState<MatchResponse | null>(null);
  const [matchPage, setMatchPage] = useState(1);
  const [matchPageSize, setMatchPageSize] = useState(DEFAULT_MATCH_PAGE_SIZE);
  const [matchFilters, setMatchFilters] = useState<ProductFilters>(defaultFilters);
  const [analysisSelectedProduct, setAnalysisSelectedProduct] = useState<Product | null>(null);
  const [analysisProductDetail, setAnalysisProductDetail] = useState<ProductDetailResponse | null>(null);
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [error, setError] = useState("");

  async function refreshMeta() {
    const [brandRows, categoryRows, settings] = await Promise.all([
      api.brands(),
      api.categories(),
      api.analysisSettings()
    ]);
    setBrands(brandRows);
    setCategories(categoryRows);
    setAnalysisSettings(settings);
  }

  async function loadAnalysis() {
    const rows = await api.analysis({ productCategory: analysisProductCategory, brands: analysisBrands, region: analysisRegion });
    setAnalysis(rows);
    setSelectedCategory((current) => {
      if (current) return rows.find((row) => row.id === current.id) ?? rows[0] ?? null;
      return rows[0] ?? null;
    });
  }

  async function refreshAfterCrawl() {
    setRunPage(1);
    await Promise.all([
      refreshMeta(),
      loadProducts(productFilters, productPage),
      loadRuns(1),
      view === "analysis" ? loadAnalysis() : Promise.resolve()
    ]);
  }

  async function refreshAfterRunDeleted() {
    setSelectedProduct(null);
    setProductDetail(null);
    await Promise.all([
      refreshMeta(),
      loadRuns(runPage),
      loadProducts(productFilters, productPage),
      view === "analysis" && selectedCategory
        ? api.matches(selectedCategory.id, { ...matchFilters, page: matchPage, pageSize: matchPageSize }).then(setMatches)
        : Promise.resolve()
    ]);
  }

  async function loadRuns(page: number) {
    try {
      const rows = await api.runs({ page, pageSize: runPageSize });
      setRuns(rows);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }

  async function loadProducts(filters: ProductFilters, page: number) {
    setLoadingProducts(true);
    setError("");
    try {
      const rows = await api.products({ ...filters, page, pageSize: productPageSize });
      setProducts(rows);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoadingProducts(false);
    }
  }

  async function downloadProductResults() {
    setExportingProducts(true);
    setError("");
    try {
      const result = await api.exportProducts(productFilters);
      saveBlob(result.blob, result.filename);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setExportingProducts(false);
    }
  }

  function updateProductFilters(filters: ProductFilters) {
    setProductPage(1);
    if (filters.productCategory !== productFilters.productCategory) {
      setSelectedProduct(null);
      setProductDetail(null);
    }
    setProductFilters(filters);
  }

  function updateProductPageSize(pageSize: number) {
    setProductPage(1);
    setProductPageSize(pageSize);
  }

  function updateRunPageSize(pageSize: number) {
    setRunPage(1);
    setRunPageSize(pageSize);
  }

  function updateMatchFilters(filters: ProductFilters) {
    setMatchPage(1);
    setMatchFilters(filters);
  }

  function updateMatchPageSize(pageSize: number) {
    setMatchPage(1);
    setMatchPageSize(pageSize);
  }

  function updateAnalysisBrands(nextBrands: string[]) {
    setAnalysisBrands(nextBrands);
    setMatchPage(1);
    setAnalysisSelectedProduct(null);
    setAnalysisProductDetail(null);
    setMatchFilters((current) => ({ ...current, productCategory: analysisProductCategory, brands: nextBrands, region: analysisRegion }));
  }

  function updateAnalysisProductCategory(productCategory: ProductCategoryKey) {
    setAnalysisProductCategory(productCategory);
    setSelectedCategory(null);
    setMatchPage(1);
    setAnalysisSelectedProduct(null);
    setAnalysisProductDetail(null);
    setMatchFilters((current) => ({ ...current, productCategory }));
  }

  function updateAnalysisRegion(region: CountryCode) {
    setAnalysisRegion(region);
    setMatchPage(1);
    setAnalysisSelectedProduct(null);
    setAnalysisProductDetail(null);
    setMatchFilters((current) => ({ ...current, productCategory: analysisProductCategory, region }));
  }

  function selectAnalysisCategory(row: AnalysisRow) {
    setSelectedCategory(row);
    setMatchPage(1);
    setAnalysisSelectedProduct(null);
    setAnalysisProductDetail(null);
    setMatchFilters((current) => ({ ...current, productCategory: row.productCategory ?? analysisProductCategory }));
  }

  useEffect(() => {
    refreshMeta().catch((caught) => setError(caught instanceof Error ? caught.message : String(caught)));
  }, []);

  useEffect(() => {
    if (view !== "analysis") return;
    loadAnalysis().catch((caught) => setError(caught instanceof Error ? caught.message : String(caught)));
  }, [view, analysisProductCategory, analysisBrands, analysisRegion]);

  useEffect(() => {
    const validBrandNames = new Set(brands.map((brand) => brand.name));
    const keptBrands = analysisBrands.filter((brand) => validBrandNames.has(brand));
    if (keptBrands.length !== analysisBrands.length) {
      updateAnalysisBrands(keptBrands);
    }
  }, [brands, analysisBrands]);

  useEffect(() => {
    loadRuns(runPage);
  }, [runPage, runPageSize]);

  useEffect(() => {
    loadProducts(productFilters, productPage);
  }, [productFilters, productPage, productPageSize]);

  useEffect(() => {
    if (!products) return;
    const totalPages = Math.max(1, Math.ceil(products.total / products.pageSize));
    if (productPage > totalPages) setProductPage(totalPages);
  }, [products, productPage]);

  useEffect(() => {
    if (!runs) return;
    const totalPages = Math.max(1, Math.ceil(runs.total / runs.pageSize));
    if (runPage > totalPages) setRunPage(totalPages);
  }, [runs, runPage]);

  useEffect(() => {
    if (!matches) return;
    const totalPages = Math.max(1, Math.ceil(matches.total / matches.pageSize));
    if (matchPage > totalPages) setMatchPage(totalPages);
  }, [matches, matchPage]);

  useEffect(() => {
    if (!selectedProduct) {
      setProductDetail(null);
      return;
    }
    api.product(selectedProduct.id, { region: productFilters.region, productCategory: productFilters.productCategory })
      .then(setProductDetail)
      .catch((caught) => setError(caught instanceof Error ? caught.message : String(caught)));
  }, [selectedProduct, productFilters.region, productFilters.productCategory]);

  useEffect(() => {
    if (view !== "analysis") return;
    if (!selectedCategory) {
      setMatches(null);
      setAnalysisSelectedProduct(null);
      setAnalysisProductDetail(null);
      return;
    }
    api.matches(selectedCategory.id, { ...matchFilters, page: matchPage, pageSize: matchPageSize })
      .then(setMatches)
      .catch((caught) => setError(caught instanceof Error ? caught.message : String(caught)));
  }, [selectedCategory, matchFilters, matchPage, matchPageSize]);

  useEffect(() => {
    if (view !== "analysis" || !analysisSelectedProduct) {
      setAnalysisProductDetail(null);
      return;
    }
    api.product(analysisSelectedProduct.id, {
      region: matchFilters.region || analysisRegion,
      productCategory: selectedCategory?.productCategory ?? analysisProductCategory
    })
      .then(setAnalysisProductDetail)
      .catch((caught) => setError(caught instanceof Error ? caught.message : String(caught)));
  }, [view, analysisSelectedProduct, matchFilters.region, analysisRegion, selectedCategory, analysisProductCategory]);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand-mark">
          <div className="mark"><LineChart size={20} /></div>
          <div>
            <strong>Google Shopping 数据监控</strong>
            <span>品牌商品抓取 / 展示 / 分析</span>
          </div>
        </div>
        <nav className="top-nav" aria-label="主导航">
          <button className={view === "products" ? "active" : ""} type="button" onClick={() => setView("products")}>
            <ShoppingBag size={16} /> 商品
          </button>
          <button className={view === "analysis" ? "active" : ""} type="button" onClick={() => setView("analysis")}>
            <BarChart3 size={16} /> 分析
          </button>
          <button className={view === "categories" ? "active" : ""} type="button" onClick={() => setView("categories")}>
            <Sparkles size={16} /> 分析设置
          </button>
          <button className={view === "settings" ? "active" : ""} type="button" onClick={() => setView("settings")}>
            <Settings size={16} /> 设置与抓取
          </button>
        </nav>
      </header>

      {error && (
        <div className="error-banner">
          <span>{error}</span>
          <button className="icon-button" type="button" onClick={() => setError("")} aria-label="关闭错误" title="关闭错误">
            <X size={16} />
          </button>
        </div>
      )}

      {view === "products" && (
        <ProductsView
          brands={brands}
          products={products}
          productPage={productPage}
          productPageSize={productPageSize}
          productFilters={productFilters}
          setProductFilters={updateProductFilters}
          onPageChange={setProductPage}
          onPageSizeChange={updateProductPageSize}
          selectedProduct={selectedProduct}
          productDetail={productDetail}
          onSelectProduct={setSelectedProduct}
          onCloseDetail={() => setSelectedProduct(null)}
          loading={loadingProducts}
          exportingProducts={exportingProducts}
          onExportProducts={downloadProductResults}
        />
      )}

      {view === "analysis" && (
        <AnalysisView
          brands={brands}
          analysis={analysis}
          analysisSettings={analysisSettings}
          analysisProductCategory={analysisProductCategory}
          analysisBrands={analysisBrands}
          analysisRegion={analysisRegion}
          onAnalysisProductCategoryChange={updateAnalysisProductCategory}
          onAnalysisBrandsChange={updateAnalysisBrands}
          onAnalysisRegionChange={updateAnalysisRegion}
          selectedCategory={selectedCategory}
          setSelectedCategory={selectAnalysisCategory}
          matches={matches}
          matchPage={matchPage}
          matchPageSize={matchPageSize}
          matchFilters={matchFilters}
          onMatchFiltersChange={updateMatchFilters}
          onMatchPageChange={setMatchPage}
          onMatchPageSizeChange={updateMatchPageSize}
          selectedProduct={analysisSelectedProduct}
          productDetail={analysisProductDetail}
          onSelectProduct={setAnalysisSelectedProduct}
          onCloseProductDetail={() => setAnalysisSelectedProduct(null)}
        />
      )}

      {view === "categories" && (
        <CategoryManagementView
          categories={categories}
          analysisSettings={analysisSettings}
          onRefresh={refreshMeta}
        />
      )}

      {view === "settings" && (
        <SettingsView
          brands={brands}
          categories={categories}
          runs={runs}
          runPage={runPage}
          runPageSize={runPageSize}
          onRunPageChange={setRunPage}
          onRunPageSizeChange={updateRunPageSize}
          onRefresh={refreshMeta}
          onCrawlStarted={refreshAfterCrawl}
          onRunDeleted={refreshAfterRunDeleted}
        />
      )}
    </div>
  );
}
