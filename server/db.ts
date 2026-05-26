import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDiamondRingProduct } from "./scrapers/diamondRing";
import type { ScrapedProduct } from "./scrapers/types";
import {
  escapeLike,
  normalizeSpace,
  nowIso,
  nullableString,
  parseJsonArray,
  parseNullableFilterNumber,
  parsePositiveInt,
  stableHash,
  toJsonArray
} from "./utils";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const dataDir = path.resolve(rootDir, "data");
fs.mkdirSync(dataDir, { recursive: true });

export const databasePath = process.env.DATABASE_PATH ?? path.join(dataDir, "googleshopping.sqlite");
export const db = new Database(databasePath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

const DEFAULT_ANALYSIS_PRICE_MIN = 200;
const DEFAULT_ANALYSIS_PRICE_MAX = 10000;
export type ProductCategoryKey = "engagement_ring" | "wedding_ring_women" | "wedding_ring_men" | "bridal_set";

export const PRODUCT_CATEGORIES: Array<{
  value: ProductCategoryKey;
  label: string;
  queryTerm: string;
  matchTerms: string[];
  excludedTerms?: string[];
  extraBrandQueryTerms?: string[];
}> = [
  {
    value: "engagement_ring",
    label: "Engagement rings",
    queryTerm: "engagement ring",
    matchTerms: ["engagement ring"]
  },
  {
    value: "wedding_ring_women",
    label: "Wedding rings",
    queryTerm: "wedding ring woman",
    matchTerms: ["wedding ring", "wedding band"]
  },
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
const DEFAULT_PRODUCT_CATEGORY = PRODUCT_CATEGORIES[0].value;

db.exec(`
CREATE TABLE IF NOT EXISTS brands (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  query TEXT NOT NULL,
  brand_group TEXT NOT NULL DEFAULT 'plain',
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS crawl_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brand_id INTEGER REFERENCES brands(id),
  product_category TEXT NOT NULL DEFAULT 'engagement_ring',
  provider TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT 'US',
  query TEXT NOT NULL,
  pages INTEGER NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  raw_count INTEGER NOT NULL DEFAULT 0,
  unique_candidate_count INTEGER NOT NULL DEFAULT 0,
  total_found INTEGER NOT NULL DEFAULT 0,
  total_saved INTEGER NOT NULL DEFAULT 0,
  ads_skipped INTEGER NOT NULL DEFAULT 0,
  error TEXT
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stable_key TEXT NOT NULL UNIQUE,
  google_product_id TEXT,
  offer_id TEXT,
  sku TEXT,
  product_code TEXT,
  brand TEXT NOT NULL,
  title TEXT NOT NULL,
  normalized_title TEXT NOT NULL,
  merchant TEXT,
  product_link TEXT,
  google_shopping_link TEXT,
  image_url TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS product_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  run_id INTEGER NOT NULL REFERENCES crawl_runs(id) ON DELETE CASCADE,
  captured_at TEXT NOT NULL,
  title TEXT NOT NULL,
  price REAL,
  currency TEXT,
  original_price REAL,
  discount_amount REAL,
  discount_percent REAL,
  rating REAL,
  review_count INTEGER,
  merchant TEXT,
  product_link TEXT,
  google_shopping_link TEXT,
  image_url TEXT,
  source_payload TEXT
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_category TEXT NOT NULL DEFAULT 'engagement_ring',
  name TEXT NOT NULL,
  semrush_volume INTEGER NOT NULL DEFAULT 0,
  synonyms TEXT NOT NULL DEFAULT '[]',
  negative_terms TEXT NOT NULL DEFAULT '[]',
  keyword_group TEXT NOT NULL DEFAULT 'plain',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS analysis_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  price_min REAL NOT NULL DEFAULT 200,
  price_max REAL NOT NULL DEFAULT 10000,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS serpapi_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  api_key TEXT NOT NULL UNIQUE,
  note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'custom',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS product_store_queries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  region TEXT NOT NULL DEFAULT 'US',
  location TEXT NOT NULL,
  normalized_location TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'serpapi',
  source_url TEXT,
  source_payload TEXT,
  status TEXT NOT NULL DEFAULT 'completed',
  store_count INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  requested_at TEXT NOT NULL,
  UNIQUE(product_id, region, normalized_location)
);

CREATE TABLE IF NOT EXISTS product_store_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  query_id INTEGER NOT NULL REFERENCES product_store_queries(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  title TEXT,
  address TEXT,
  distance TEXT,
  phone TEXT,
  hours TEXT,
  link TEXT,
  logo TEXT,
  price REAL,
  currency TEXT,
  original_price REAL,
  rating REAL,
  review_count INTEGER,
  availability TEXT,
  shipping TEXT,
  total REAL,
  source_payload TEXT
);

CREATE INDEX IF NOT EXISTS idx_products_brand ON products(brand);
CREATE INDEX IF NOT EXISTS idx_products_normalized_title ON products(normalized_title);
CREATE INDEX IF NOT EXISTS idx_snapshots_product_captured ON product_snapshots(product_id, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_snapshots_run ON product_snapshots(run_id);
CREATE INDEX IF NOT EXISTS idx_runs_started ON crawl_runs(started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_product_category_name ON categories(product_category, name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_serpapi_keys_created ON serpapi_keys(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_store_queries_product_region ON product_store_queries(product_id, region, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_store_results_query ON product_store_results(query_id);
`);

const crawlRunColumns = db.prepare("PRAGMA table_info(crawl_runs)").all() as Array<{ name: string; notnull: number }>;
if (!crawlRunColumns.some((column) => column.name === "unique_candidate_count")) {
  db.prepare("ALTER TABLE crawl_runs ADD COLUMN unique_candidate_count INTEGER NOT NULL DEFAULT 0").run();
}
if (!crawlRunColumns.some((column) => column.name === "product_category")) {
  db.exec("ALTER TABLE crawl_runs ADD COLUMN product_category TEXT NOT NULL DEFAULT 'engagement_ring'");
}

const crawlRunColumnsAfterAdd = db.prepare("PRAGMA table_info(crawl_runs)").all() as Array<{ name: string; notnull: number }>;
const crawlRunBrandColumn = crawlRunColumnsAfterAdd.find((column) => column.name === "brand_id");
if (crawlRunBrandColumn?.notnull) {
  const migrateCrawlRuns = db.transaction(() => {
    db.exec(`
      CREATE TABLE crawl_runs_nullable (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        brand_id INTEGER REFERENCES brands(id),
        product_category TEXT NOT NULL DEFAULT 'engagement_ring',
        provider TEXT NOT NULL,
        region TEXT NOT NULL DEFAULT 'US',
        query TEXT NOT NULL,
        pages INTEGER NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        raw_count INTEGER NOT NULL DEFAULT 0,
        unique_candidate_count INTEGER NOT NULL DEFAULT 0,
        total_found INTEGER NOT NULL DEFAULT 0,
        total_saved INTEGER NOT NULL DEFAULT 0,
        ads_skipped INTEGER NOT NULL DEFAULT 0,
        error TEXT
      );

      INSERT INTO crawl_runs_nullable (
        id, brand_id, product_category, provider, region, query, pages, status, started_at, finished_at,
        raw_count, unique_candidate_count, total_found, total_saved, ads_skipped, error
      )
      SELECT
        id, brand_id, product_category, provider, region, query, pages, status, started_at, finished_at,
        raw_count, unique_candidate_count, total_found, total_saved, ads_skipped, error
      FROM crawl_runs;

      DROP TABLE crawl_runs;
      ALTER TABLE crawl_runs_nullable RENAME TO crawl_runs;
      CREATE INDEX IF NOT EXISTS idx_runs_started ON crawl_runs(started_at DESC);
    `);
  });
  db.pragma("foreign_keys = OFF");
  try {
    migrateCrawlRuns();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

const brandColumns = db.prepare("PRAGMA table_info(brands)").all() as Array<{ name: string }>;
if (!brandColumns.some((column) => column.name === "sort_order")) {
  db.exec("ALTER TABLE brands ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0");
  db.exec("UPDATE brands SET sort_order = id WHERE sort_order = 0");
}
if (!brandColumns.some((column) => column.name === "brand_group")) {
  db.exec("ALTER TABLE brands ADD COLUMN brand_group TEXT NOT NULL DEFAULT 'plain'");
}

const categoryColumns = db.prepare("PRAGMA table_info(categories)").all() as Array<{ name: string }>;
if (!categoryColumns.some((column) => column.name === "product_category")) {
  db.exec("ALTER TABLE categories ADD COLUMN product_category TEXT NOT NULL DEFAULT 'engagement_ring'");
}
if (!categoryColumns.some((column) => column.name === "keyword_group")) {
  db.exec("ALTER TABLE categories ADD COLUMN keyword_group TEXT NOT NULL DEFAULT 'plain'");
}
if (!categoryColumns.some((column) => column.name === "negative_terms")) {
  db.exec("ALTER TABLE categories ADD COLUMN negative_terms TEXT NOT NULL DEFAULT '[]'");
}

const categoryUniqueIndexes = db.prepare("PRAGMA index_list(categories)").all() as Array<{ name: string; unique: number; origin: string }>;
if (categoryUniqueIndexes.some((index) => index.unique && index.origin === "u")) {
  const migrateCategories = db.transaction(() => {
    db.exec(`
      CREATE TABLE categories_scoped (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        product_category TEXT NOT NULL DEFAULT 'engagement_ring',
        name TEXT NOT NULL,
        semrush_volume INTEGER NOT NULL DEFAULT 0,
        synonyms TEXT NOT NULL DEFAULT '[]',
        negative_terms TEXT NOT NULL DEFAULT '[]',
        keyword_group TEXT NOT NULL DEFAULT 'plain',
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      INSERT INTO categories_scoped (
        id, product_category, name, semrush_volume, synonyms, negative_terms, keyword_group, active, created_at
      )
      SELECT
        id, product_category, name, semrush_volume, synonyms, negative_terms, keyword_group, active, created_at
      FROM categories;

      DROP TABLE categories;
      ALTER TABLE categories_scoped RENAME TO categories;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_product_category_name ON categories(product_category, name COLLATE NOCASE);
    `);
  });
  migrateCategories();
}

const storeResultColumns = db.prepare("PRAGMA table_info(product_store_results)").all() as Array<{ name: string }>;
for (const [name, type] of [
  ["address", "TEXT"],
  ["distance", "TEXT"],
  ["phone", "TEXT"],
  ["hours", "TEXT"]
] as const) {
  if (!storeResultColumns.some((column) => column.name === name)) {
    db.exec(`ALTER TABLE product_store_results ADD COLUMN ${name} ${type}`);
  }
}

const serpApiKeyColumns = db.prepare("PRAGMA table_info(serpapi_keys)").all() as Array<{ name: string }>;
for (const [name, type] of [
  ["source", "TEXT NOT NULL DEFAULT 'custom'"],
  ["active", "INTEGER NOT NULL DEFAULT 1"]
] as const) {
  if (!serpApiKeyColumns.some((column) => column.name === name)) {
    db.exec(`ALTER TABLE serpapi_keys ADD COLUMN ${name} ${type}`);
  }
}

const DATABASE_DATA_TABLES = [
  "brands",
  "categories",
  "analysis_settings",
  "serpapi_keys",
  "products",
  "crawl_runs",
  "product_snapshots",
  "product_store_queries",
  "product_store_results"
] as const;

const DATABASE_CLEAR_ORDER = [
  "product_store_results",
  "product_store_queries",
  "product_snapshots",
  "crawl_runs",
  "products",
  "categories",
  "analysis_settings",
  "serpapi_keys",
  "brands"
] as const;

const DATABASE_INSERT_ORDER = [
  "brands",
  "categories",
  "analysis_settings",
  "serpapi_keys",
  "products",
  "crawl_runs",
  "product_snapshots",
  "product_store_queries",
  "product_store_results"
] as const;

function backupStamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function quoteIdentifier(value: string) {
  return `"${value.replace(/"/g, "\"\"")}"`;
}

function countRows(connection: Database.Database, table: string) {
  const row = connection.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`).get() as { count: number };
  return row.count;
}

function dataTableCounts(connection: Database.Database) {
  return Object.fromEntries(DATABASE_DATA_TABLES.map((table) => [table, countRows(connection, table)])) as Record<string, number>;
}

function tableColumnNames(schema: "main" | "restore_db", table: string) {
  return (
    db.prepare(`PRAGMA ${schema}.table_info(${quoteIdentifier(table)})`).all() as Array<{ name: string }>
  ).map((column) => column.name);
}

function inspectDatabaseFile(filePath: string) {
  const candidate = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    const integrityRow = candidate.prepare("PRAGMA integrity_check").get() as Record<string, string>;
    const integrity = Object.values(integrityRow)[0];
    if (integrity !== "ok") throw new Error(`数据库完整性检查失败：${integrity}`);

    const tableRows = candidate
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const tableNames = new Set(tableRows.map((row) => row.name));
    const missingTables = DATABASE_DATA_TABLES.filter((table) => !tableNames.has(table));
    if (missingTables.length > 0) {
      throw new Error(`备份文件缺少数据表：${missingTables.join(", ")}`);
    }

    return {
      counts: dataTableCounts(candidate),
      sizeBytes: fs.statSync(filePath).size
    };
  } finally {
    candidate.close();
  }
}

export async function createDatabaseBackupFile() {
  db.pragma("wal_checkpoint(PASSIVE)");
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "googleshopping-backup-"));
  const filename = `googleshopping-backup-${backupStamp()}.sqlite`;
  const filePath = path.join(tempDir, filename);
  await db.backup(filePath);
  return { filePath, filename, cleanupDir: tempDir };
}

async function createPreRestoreBackup() {
  db.pragma("wal_checkpoint(PASSIVE)");
  const backupDir = path.join(path.dirname(databasePath), "backups");
  fs.mkdirSync(backupDir, { recursive: true });
  const filename = `before-restore-${backupStamp()}.sqlite`;
  const filePath = path.join(backupDir, filename);
  await db.backup(filePath);
  return { filePath, filename };
}

export async function restoreDatabaseFromBackupFile(filePath: string) {
  const source = inspectDatabaseFile(filePath);
  const preRestoreBackup = await createPreRestoreBackup();

  try {
    db.exec("DETACH DATABASE restore_db");
  } catch {
    // No restore database is attached yet.
  }

  db.prepare("ATTACH DATABASE ? AS restore_db").run(filePath);
  db.pragma("foreign_keys = OFF");
  try {
    const restoreTransaction = db.transaction(() => {
      DATABASE_CLEAR_ORDER.forEach((table) => {
        db.prepare(`DELETE FROM ${quoteIdentifier(table)}`).run();
      });

      DATABASE_INSERT_ORDER.forEach((table) => {
        const targetColumns = tableColumnNames("main", table);
        const sourceColumnSet = new Set(tableColumnNames("restore_db", table));
        const columns = targetColumns.filter((column) => sourceColumnSet.has(column));
        if (columns.length === 0) return;
        const columnSql = columns.map(quoteIdentifier).join(", ");
        db.prepare(`
          INSERT INTO ${quoteIdentifier(table)} (${columnSql})
          SELECT ${columnSql}
          FROM restore_db.${quoteIdentifier(table)}
        `).run();
      });

      DATABASE_DATA_TABLES.forEach((table) => {
        if (!tableColumnNames("main", table).includes("id")) return;
        const row = db.prepare(`SELECT COALESCE(MAX(id), 0) AS seq FROM ${quoteIdentifier(table)}`).get() as { seq: number };
        db.prepare("DELETE FROM sqlite_sequence WHERE name = ?").run(table);
        db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)").run(table, row.seq);
      });

      const foreignKeyErrors = db.prepare("PRAGMA foreign_key_check").all();
      if (foreignKeyErrors.length > 0) {
        throw new Error(`恢复后的数据外键检查失败：${foreignKeyErrors.length} 处`);
      }
    });

    restoreTransaction();
  } finally {
    db.pragma("foreign_keys = ON");
    db.exec("DETACH DATABASE restore_db");
  }

  return {
    restored: true,
    source,
    current: {
      counts: dataTableCounts(db)
    },
    preRestoreBackup
  };
}

export const DEFAULT_BRANDS = [
  "Blue Nile",
  "James Allen",
  "Tiffany & Co",
  "Kimai",
  "Rare Carat",
  "Taylor & Hart",
  "KAY Jewelers",
  "Brilliant Earth",
  "Zales",
  "Jared",
  "Diamondere",
  "Shane Company",
  "Pandora",
  "Best Brilliance",
  "Grown Brilliance",
  "Eternate",
  "David Yurman",
  "MiaDonna",
  "Jeulia",
  "Quince",
  "Jewlr",
  "Ross–Simons",
  "Shesaidyes",
  "Angara",
  "Manly Bands",
  "MollyJewelryUS",
  "Frank Darling",
  "Bradford Exchange",
  "Ferko's Fine Jewelry",
  "Maxine",
  "James Avery",
  "Mejuri",
  "Rodiffy",
  "Modern Gents",
  "Louilyjewelry",
  "Enso Rings",
  "Helzberg Diamonds",
  "RBL",
  "Alexis Russell",
  "Karatlove",
  "Thorsten",
  "VRAI",
  "Staghead Designs",
  "Disney",
  "Baby Gold",
  "Awareness Avenue Jewelry Llc",
  "Groove Life",
  "Cartier",
  "Felicegals",
  "QALO",
  "Glencara",
  "Knot Theory",
  "Fran & Co.",
  "Jean Dousset",
  "REEDS ECONIC",
  "Brilliance",
  "Patrick Adair Designs",
  "Neil Lane",
  "Ring Concierge",
  "Pascal Official",
  "Brilliance Fine Jewelry",
  "Starlandus",
  "Itao Jewelry",
  "RobinHood Diamonds",
  "Antler Rings",
  "Catbird",
  "Keyzar",
  "John Hardy",
  "Tiffany & Co.",
  "Gucci",
  "Charles & Colvard",
  "MSBLUE Jewelry",
  "Le Vian",
  "Ana Luisa",
  "Swarovski",
  "gorjana",
  "Linjer",
  "Made By Mary",
  "Van Cleef & Arpels",
  "BVLGARI",
  "Northern Royal",
  "AUrate",
  "Hellolce",
  "Mill Rock East",
  "Pompeii3",
  "Esdomera",
  "thorum",
  "The Natural Sapphire Company",
  "graff",
  "witchclarity",
  "Readyourheart",
  "Macy's",
  "james michelle",
  "FROST NYC",
  "Girls Crew",
  "Brook & York",
  "Friendly Diamonds",
  "WILLWORK JEWELRY",
  "Pura Vida",
  "My Trio Rings",
  "Dior",
  "Callie",
  "GLD"
];

const DEFAULT_BLUE_BRANDS = new Set([
  "Blue Nile",
  "James Allen",
  "Tiffany & Co",
  "Kimai",
  "Rare Carat",
  "Taylor & Hart",
  "KAY Jewelers",
  "Brilliant Earth",
  "Zales",
  "Jared",
  "Diamondere",
  "Shane Company",
  "Pandora",
  "Best Brilliance",
  "Grown Brilliance",
  "Eternate",
  "David Yurman",
  "MiaDonna",
  "Jeulia",
  "Quince",
  "Jewlr",
  "Ross–Simons",
  "Shesaidyes",
  "Angara",
  "Manly Bands",
  "MollyJewelryUS",
  "Frank Darling",
  "Bradford Exchange",
  "Ferko's Fine Jewelry"
]);

export const DEFAULT_ANALYSIS_CATEGORIES = [
  { name: "diamond engagement ring", semrushVolume: 1642670, keywordGroup: "blue" },
  { name: "lab diamond engagement ring", semrushVolume: 182370, keywordGroup: "blue" },
  { name: "men's engagement ring", semrushVolume: 180870, keywordGroup: "plain" },
  { name: "gold engagement ring", semrushVolume: 177830, keywordGroup: "plain" },
  { name: "vintage style engagement ring", semrushVolume: 144280, keywordGroup: "plain" },
  { name: "oval cut engagement ring", semrushVolume: 124200, keywordGroup: "blue" },
  { name: "emerald cut engagement ring", semrushVolume: 109100, keywordGroup: "blue" },
  { name: "pear cut engagement ring", semrushVolume: 102670, keywordGroup: "blue" },
  { name: "3 carat engagement ring", semrushVolume: 98340, keywordGroup: "blue" },
  { name: "marquise cut engagement ring", semrushVolume: 95830, keywordGroup: "blue" },
  { name: "princess cut engagement ring", semrushVolume: 88150, keywordGroup: "blue" },
  { name: "2 carat engagement ring", semrushVolume: 87950, keywordGroup: "blue" },
  { name: "1 carat engagement ring", semrushVolume: 69920, keywordGroup: "blue" },
  { name: "5 carat engagement ring", semrushVolume: 63660, keywordGroup: "blue" },
  { name: "white gold engagement ring", semrushVolume: 62010, keywordGroup: "plain" },
  { name: "round cut engagement ring", semrushVolume: 59680, keywordGroup: "blue" },
  { name: "unique engagement ring", semrushVolume: 56560, keywordGroup: "plain" },
  { name: "three stone engagement ring", semrushVolume: 56170, keywordGroup: "plain" },
  { name: "rose gold engagement ring", semrushVolume: 52150, keywordGroup: "plain" },
  { name: "4 carat engagement ring", semrushVolume: 46970, keywordGroup: "blue" },
  { name: "halo engagement ring", semrushVolume: 43920, keywordGroup: "plain" },
  { name: "asscher cut engagement ring", semrushVolume: 35210, keywordGroup: "blue" },
  { name: "cushion cut engagement ring", semrushVolume: 34800, keywordGroup: "blue" },
  { name: "heart cut engagement ring", semrushVolume: 33940, keywordGroup: "blue" },
  { name: "Platinum engagement ring", semrushVolume: 32640, keywordGroup: "plain" },
  { name: "radiant cut engagement ring", semrushVolume: 30460, keywordGroup: "blue" },
  { name: "simple engagement ring", semrushVolume: 30360, keywordGroup: "plain" },
  { name: "yellow gold engagement ring", semrushVolume: 27810, keywordGroup: "plain" },
  { name: "solitaire engagement ring", semrushVolume: 25170, keywordGroup: "plain" },
  { name: "floral engagement ring", semrushVolume: 24040, keywordGroup: "plain" },
  { name: "cluster engagement ring", semrushVolume: 23350, keywordGroup: "plain" },
  { name: "art deco engagement ring", semrushVolume: 23260, keywordGroup: "plain" },
  { name: "bezel engagement ring", semrushVolume: 22070, keywordGroup: "plain" },
  { name: "0.5 carat engagement ring", semrushVolume: 21610, keywordGroup: "plain" },
  { name: "natural diamond engagement ring", semrushVolume: 20240, keywordGroup: "plain" },
  { name: "1.5 carat engagement ring", semrushVolume: 18480, keywordGroup: "plain" },
  { name: "pave engagement ring", semrushVolume: 18440, keywordGroup: "plain" },
  { name: "modern engagement ring", semrushVolume: 15270, keywordGroup: "plain" },
  { name: "baguette engagement ring", semrushVolume: 15140, keywordGroup: "plain" },
  { name: "2.5 carat engagement ring", semrushVolume: 14390, keywordGroup: "plain" },
  { name: "classic engagement ring", semrushVolume: 12740, keywordGroup: "plain" },
  { name: "toi et moi engagement ring", semrushVolume: 12430, keywordGroup: "plain" },
  { name: "thin band engagement ring", semrushVolume: 11910, keywordGroup: "plain" },
  { name: "hidden halo engagement ring", semrushVolume: 11440, keywordGroup: "plain" },
  { name: "wide band engagement ring", semrushVolume: 10800, keywordGroup: "plain" },
  { name: "infinity style engagement ring", semrushVolume: 9650, keywordGroup: "plain" },
  { name: "twist style engagement ring", semrushVolume: 8500, keywordGroup: "plain" },
  { name: "five stone engagement ring", semrushVolume: 7960, keywordGroup: "plain" },
  { name: "cathedral engagement ring", semrushVolume: 6030, keywordGroup: "plain" },
  { name: "3.5 carat engagement ring", semrushVolume: 5370, keywordGroup: "plain" },
  { name: "nature inspired engagement ring", semrushVolume: 5280, keywordGroup: "plain" },
  { name: "split shank engagement ring", semrushVolume: 5260, keywordGroup: "plain" }
];

export const DEFAULT_WEDDING_RING_WOMEN_CATEGORIES = [
  { name: "wedding ring woman", semrushVolume: 781840, keywordGroup: "blue" },
  { name: "gold wedding ring woman", semrushVolume: 226160, keywordGroup: "blue" },
  { name: "diamond wedding ring woman", semrushVolume: 179590, keywordGroup: "blue" },
  { name: "white gold wedding ring woman", semrushVolume: 69390, keywordGroup: "blue" },
  { name: "vintage", semrushVolume: 60840, keywordGroup: "plain" },
  { name: "platinum", semrushVolume: 59900, keywordGroup: "plain" },
  { name: "unique", semrushVolume: 47560, keywordGroup: "plain" },
  { name: "rose gold", semrushVolume: 33050, keywordGroup: "plain" },
  { name: "emerald cut", semrushVolume: 31030, keywordGroup: "plain" },
  { name: "simple", semrushVolume: 29230, keywordGroup: "plain" },
  { name: "sapphire", semrushVolume: 19960, keywordGroup: "plain" },
  { name: "oval", semrushVolume: 17810, keywordGroup: "plain" },
  { name: "yellow gold", semrushVolume: 17760, keywordGroup: "plain" },
  { name: "stackable", semrushVolume: 16530, keywordGroup: "plain" },
  { name: "princess", semrushVolume: 16240, keywordGroup: "plain" },
  { name: "curved", semrushVolume: 14430, keywordGroup: "plain" },
  { name: "opal", semrushVolume: 13540, keywordGroup: "plain" },
  { name: "marquise", semrushVolume: 11630, keywordGroup: "plain" },
  { name: "classic", semrushVolume: 10960, keywordGroup: "plain" },
  { name: "ruby", semrushVolume: 10480, keywordGroup: "plain" },
  { name: "pear", semrushVolume: 9550, keywordGroup: "plain" },
  { name: "eternity", semrushVolume: 8400, keywordGroup: "plain" },
  { name: "turquoise", semrushVolume: 8170, keywordGroup: "plain" },
  { name: "baguette", semrushVolume: 7950, keywordGroup: "plain" },
  { name: "modern", semrushVolume: 7230, keywordGroup: "plain" },
  { name: "asscher", semrushVolume: 7170, keywordGroup: "plain" },
  { name: "thin", semrushVolume: 6870, keywordGroup: "plain" },
  { name: "wide", semrushVolume: 6610, keywordGroup: "plain" },
  { name: "pearl", semrushVolume: 6330, keywordGroup: "plain" },
  { name: "round", semrushVolume: 5930, keywordGroup: "plain" },
  { name: "open", semrushVolume: 5650, keywordGroup: "plain" },
  { name: "2 ct", semrushVolume: 5440, keywordGroup: "plain" }
];

export const DEFAULT_WEDDING_RING_MEN_CATEGORIES = [
  { name: "wedding ring men", semrushVolume: 402180, keywordGroup: "blue" },
  { name: "gold wedding ring men", semrushVolume: 136010, keywordGroup: "blue" },
  { name: "diamond wedding ring men", semrushVolume: 73530, keywordGroup: "blue" },
  { name: "platinum wedding ring men", semrushVolume: 24960, keywordGroup: "blue" },
  { name: "white gold", semrushVolume: 24760, keywordGroup: "plain" },
  { name: "unique", semrushVolume: 24580, keywordGroup: "plain" },
  { name: "tungsten", semrushVolume: 24460, keywordGroup: "plain" },
  { name: "titanium", semrushVolume: 21320, keywordGroup: "plain" },
  { name: "rose gold", semrushVolume: 15530, keywordGroup: "plain" },
  { name: "black diamond", semrushVolume: 14620, keywordGroup: "plain" },
  { name: "yellow gold", semrushVolume: 8900, keywordGroup: "plain" },
  { name: "vintage", semrushVolume: 5830, keywordGroup: "plain" },
  { name: "celtic", semrushVolume: 5290, keywordGroup: "plain" }
];

export const DEFAULT_BRIDAL_SET_CATEGORIES = [
  { name: "bridal set", semrushVolume: 231210, keywordGroup: "blue" },
  { name: "gold bridal set", semrushVolume: 5180, keywordGroup: "blue" },
  { name: "oval bridal set", semrushVolume: 6810, keywordGroup: "blue" },
  { name: "pear bridal set", semrushVolume: 6430, keywordGroup: "blue" }
];

const brandCount = db.prepare("SELECT COUNT(*) as count FROM brands").get() as { count: number };
if (brandCount.count === 0) {
  const insertDefaultBrand = db.prepare("INSERT INTO brands (name, query, brand_group, sort_order, active, created_at) VALUES (?, ?, ?, ?, 1, ?)");
  const createdAt = nowIso();
  DEFAULT_BRANDS.forEach((brand, index) => {
    insertDefaultBrand.run(brand, brand, DEFAULT_BLUE_BRANDS.has(brand) ? "blue" : "plain", index + 1, createdAt);
  });
}

const categoryCount = db.prepare("SELECT COUNT(*) as count FROM categories").get() as { count: number };
if (categoryCount.count === 0) {
  const insertDefaultCategory = db.prepare("INSERT INTO categories (product_category, name, semrush_volume, synonyms, negative_terms, keyword_group, active, created_at) VALUES (?, ?, ?, '[]', '[]', ?, 1, ?)");
  const createdAt = nowIso();
  DEFAULT_ANALYSIS_CATEGORIES.forEach((category) => {
    insertDefaultCategory.run("engagement_ring", category.name, category.semrushVolume, category.keywordGroup, createdAt);
  });
}

const weddingCategoryCount = db
  .prepare("SELECT COUNT(*) as count FROM categories WHERE product_category = 'wedding_ring_women'")
  .get() as { count: number };
if (weddingCategoryCount.count === 0) {
  const insertWeddingCategory = db.prepare(
    "INSERT OR IGNORE INTO categories (product_category, name, semrush_volume, synonyms, negative_terms, keyword_group, active, created_at) VALUES ('wedding_ring_women', ?, ?, '[]', '[]', ?, 1, ?)"
  );
  const createdAt = nowIso();
  DEFAULT_WEDDING_RING_WOMEN_CATEGORIES.forEach((category) => {
    insertWeddingCategory.run(category.name, category.semrushVolume, category.keywordGroup, createdAt);
  });
}

const migrateWeddingCategoryNames = db.transaction(() => {
  const existingNames = new Set(
    (db.prepare("SELECT lower(name) AS name FROM categories").all() as Array<{ name: string }>).map((row) => row.name)
  );
  const updateCategoryName = db.prepare(
    "UPDATE categories SET name = ? WHERE product_category = 'wedding_ring_women' AND lower(name) = lower(?)"
  );

  for (const category of DEFAULT_WEDDING_RING_WOMEN_CATEGORIES) {
    if (category.name === "wedding ring woman") continue;
    const legacyName = category.keywordGroup === "blue"
      ? category.name.replace(/\s+wedding ring woman$/i, "")
      : `${category.name} wedding ring woman`;
    const targetName = category.name.toLowerCase();
    if (existingNames.has(targetName)) continue;
    updateCategoryName.run(category.name, legacyName);
    existingNames.add(targetName);
  }
});
migrateWeddingCategoryNames();

const menWeddingCategoryCount = db
  .prepare("SELECT COUNT(*) as count FROM categories WHERE product_category = 'wedding_ring_men'")
  .get() as { count: number };
if (menWeddingCategoryCount.count === 0) {
  const insertMenWeddingCategory = db.prepare(
    "INSERT OR IGNORE INTO categories (product_category, name, semrush_volume, synonyms, negative_terms, keyword_group, active, created_at) VALUES ('wedding_ring_men', ?, ?, '[]', '[]', ?, 1, ?)"
  );
  const createdAt = nowIso();
  DEFAULT_WEDDING_RING_MEN_CATEGORIES.forEach((category) => {
    insertMenWeddingCategory.run(category.name, category.semrushVolume, category.keywordGroup, createdAt);
  });
}

const bridalSetCategoryCount = db
  .prepare("SELECT COUNT(*) as count FROM categories WHERE product_category = 'bridal_set'")
  .get() as { count: number };
if (bridalSetCategoryCount.count === 0) {
  const insertBridalSetCategory = db.prepare(
    "INSERT OR IGNORE INTO categories (product_category, name, semrush_volume, synonyms, negative_terms, keyword_group, active, created_at) VALUES ('bridal_set', ?, ?, '[]', '[]', ?, 1, ?)"
  );
  const createdAt = nowIso();
  DEFAULT_BRIDAL_SET_CATEGORIES.forEach((category) => {
    insertBridalSetCategory.run(category.name, category.semrushVolume, category.keywordGroup, createdAt);
  });
}

const analysisSettingsCount = db.prepare("SELECT COUNT(*) as count FROM analysis_settings").get() as { count: number };
if (analysisSettingsCount.count === 0) {
  db.prepare("INSERT INTO analysis_settings (id, price_min, price_max, updated_at) VALUES (1, ?, ?, ?)").run(
    DEFAULT_ANALYSIS_PRICE_MIN,
    DEFAULT_ANALYSIS_PRICE_MAX,
    nowIso()
  );
}

export type BrandRow = {
  id: number;
  name: string;
  query: string;
  brand_group: "blue" | "plain";
  sort_order: number;
  active: 0 | 1;
  created_at: string;
  product_count?: number;
  productCount?: number;
};

export type CategoryRow = {
  id: number;
  product_category: ProductCategoryKey;
  name: string;
  semrush_volume: number;
  synonyms: string;
  negative_terms: string;
  keyword_group: "blue" | "plain";
  active: 0 | 1;
  created_at: string;
};

export type AnalysisSettingsRow = {
  id: 1;
  price_min: number;
  price_max: number;
  updated_at: string;
};

export type SerpApiKeyRow = {
  id: number;
  api_key: string;
  note: string;
  source: "env" | "custom";
  active: 0 | 1;
  created_at: string;
  updated_at: string;
};

export type StoreResultInput = {
  position?: number | null;
  name: string;
  title?: string | null;
  address?: string | null;
  distance?: string | null;
  phone?: string | null;
  hours?: string | null;
  link?: string | null;
  logo?: string | null;
  price?: number | null;
  currency?: string | null;
  originalPrice?: number | null;
  rating?: number | null;
  reviewCount?: number | null;
  availability?: string | null;
  shipping?: string | null;
  total?: number | null;
  sourcePayload?: unknown;
};

export type ProductFilters = {
  q?: unknown;
  q2?: unknown;
  q3?: unknown;
  qExclude?: unknown;
  brand?: unknown;
  brands?: unknown;
  productCategory?: unknown;
  region?: unknown;
  minPrice?: unknown;
  maxPrice?: unknown;
  minReviews?: unknown;
  maxReviews?: unknown;
  minRating?: unknown;
  sort?: unknown;
  order?: unknown;
  page?: unknown;
  pageSize?: unknown;
};

const SORT_COLUMNS: Record<string, string> = {
  title: "p.title",
  brand: "p.brand",
  price: "latest.price",
  review_count: "latest.review_count",
  rating: "latest.rating",
  last_seen_at: "p.last_seen_at",
  discount_percent: "latest.discount_percent"
};

function parseRegion(value: unknown) {
  const region = nullableString(value)?.toUpperCase();
  if (region === "US" || region === "AU") return region;
  return null;
}

export function parseProductCategory(value: unknown): ProductCategoryKey | null {
  const key = nullableString(value);
  if (key && PRODUCT_CATEGORIES.some((category) => category.value === key)) return key as ProductCategoryKey;
  return null;
}

function productCategoryConfig(value: unknown) {
  const key = parseProductCategory(value) ?? DEFAULT_PRODUCT_CATEGORY;
  return PRODUCT_CATEGORIES.find((category) => category.value === key) ?? PRODUCT_CATEGORIES[0];
}

export function listProductCategories() {
  return PRODUCT_CATEGORIES;
}

function parseStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => parseStringList(item));
  }
  const text = nullableString(value);
  if (!text) return [];
  return text
    .split(",")
    .map((item) => normalizeSpace(item))
    .filter(Boolean)
    .filter((item, index, all) => all.indexOf(item) === index);
}

function latestProductsSql(where: string, sortSql: string, limitOffset = true, latestWhere = "") {
  return `
    WITH latest AS (
      SELECT *
      FROM (
        SELECT
          product_snapshots.*,
          crawl_runs.region,
          crawl_runs.product_category,
          ROW_NUMBER() OVER (PARTITION BY product_id ORDER BY product_snapshots.captured_at DESC, product_snapshots.id DESC) AS rn
        FROM product_snapshots
        JOIN crawl_runs ON crawl_runs.id = product_snapshots.run_id
        ${latestWhere}
      )
      WHERE rn = 1
    )
    SELECT
      p.*,
      latest.price,
      latest.currency,
      latest.original_price,
      latest.discount_amount,
      latest.discount_percent,
      latest.rating,
      latest.review_count,
      latest.region AS latest_region,
      latest.product_category AS latest_product_category,
      latest.captured_at AS latest_captured_at,
      latest.merchant AS latest_merchant
    FROM products p
    LEFT JOIN latest ON latest.product_id = p.id
    ${where}
    ORDER BY ${sortSql}
    ${limitOffset ? "LIMIT @limit OFFSET @offset" : ""}
  `;
}

function buildProductQuery(filters: ProductFilters, extraWhere: string[] = [], extraParams: Record<string, unknown> = {}) {
  const where = [...extraWhere];
  const latestWhere: string[] = [];
  const params: Record<string, unknown> = { ...extraParams };

  const region = parseRegion(filters.region);
  if (region) {
    latestWhere.push("crawl_runs.region = @region");
    where.push("latest.id IS NOT NULL");
    params.region = region;
  }

  const productCategory = parseProductCategory(filters.productCategory);
  if (productCategory) {
    latestWhere.push("crawl_runs.product_category = @productCategory");
    where.push("latest.id IS NOT NULL");
    params.productCategory = productCategory;
  }

  [filters.q, filters.q2, filters.q3]
    .map((value) => nullableString(value))
    .filter((value): value is string => Boolean(value))
    .forEach((q, index) => {
      const key = `q${index}`;
      where.push(`p.normalized_title LIKE @${key} ESCAPE '\\'`);
      params[key] = `%${escapeLike(q.toLowerCase())}%`;
    });

  parseStringList(filters.qExclude).forEach((term, index) => {
    const key = `qExclude${index}`;
    where.push(`p.normalized_title NOT LIKE @${key} ESCAPE '\\'`);
    params[key] = `%${escapeLike(term.toLowerCase())}%`;
  });

  const brands = [...parseStringList(filters.brands), ...parseStringList(filters.brand)]
    .filter((item, index, all) => all.indexOf(item) === index);
  if (brands.length > 0) {
    const placeholders = brands.map((_, index) => `@brand${index}`);
    where.push(`p.brand IN (${placeholders.join(", ")})`);
    brands.forEach((brand, index) => {
      params[`brand${index}`] = brand;
    });
  }

  const minPrice = parseNullableFilterNumber(filters.minPrice);
  if (minPrice !== null) {
    where.push("latest.price >= @minPrice");
    params.minPrice = minPrice;
  }

  const maxPrice = parseNullableFilterNumber(filters.maxPrice);
  if (maxPrice !== null) {
    where.push("latest.price <= @maxPrice");
    params.maxPrice = maxPrice;
  }

  const minReviews = parseNullableFilterNumber(filters.minReviews);
  if (minReviews !== null) {
    where.push("latest.review_count >= @minReviews");
    params.minReviews = minReviews;
  }

  const maxReviews = parseNullableFilterNumber(filters.maxReviews);
  if (maxReviews !== null) {
    where.push("latest.review_count <= @maxReviews");
    params.maxReviews = maxReviews;
  }

  const minRating = parseNullableFilterNumber(filters.minRating);
  if (minRating !== null) {
    where.push("latest.rating >= @minRating");
    params.minRating = minRating;
  }

  const page = parsePositiveInt(filters.page, 1, 10000);
  const pageSize = parsePositiveInt(filters.pageSize, 40, 200);
  params.limit = pageSize;
  params.offset = (page - 1) * pageSize;

  const sort = SORT_COLUMNS[String(filters.sort ?? "last_seen_at")] ?? SORT_COLUMNS.last_seen_at;
  const order = String(filters.order ?? "desc").toLowerCase() === "asc" ? "ASC" : "DESC";
  const sortSql = `${sort} ${order}, p.id DESC`;
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const latestWhereSql = latestWhere.length ? `WHERE ${latestWhere.join(" AND ")}` : "";
  return { whereSql, latestWhereSql, sortSql, params, page, pageSize };
}

export function listBrands() {
  return db
    .prepare(
      `
      SELECT
        brands.*,
        COALESCE(product_counts.product_count, 0) AS product_count
      FROM brands
      LEFT JOIN (
        SELECT lower(brand) AS normalized_brand, COUNT(*) AS product_count
        FROM products
        GROUP BY lower(brand)
      ) product_counts ON product_counts.normalized_brand = lower(brands.name)
      ORDER BY brands.sort_order ASC, brands.id ASC
      `
    )
    .all()
    .map((brand) => ({
      ...(brand as BrandRow),
      productCount: (brand as BrandRow).product_count ?? 0
    }));
}

function parseBrandGroup(value: unknown) {
  return value === "blue" ? "blue" : "plain";
}

function findBrandByName(name: string) {
  return db.prepare("SELECT * FROM brands WHERE lower(name) = lower(?) LIMIT 1").get(name) as BrandRow | undefined;
}

function nextBrandSortOrder() {
  return (db.prepare("SELECT COALESCE(MAX(sort_order), 0) AS value FROM brands").get() as { value: number }).value + 1;
}

export function createBrand(input: { name: string; query?: string; brandGroup?: string }) {
  const name = normalizeSpace(input.name);
  const query = normalizeSpace(input.query || input.name);
  const brandGroup = parseBrandGroup(input.brandGroup);
  if (!name || !query) throw new Error("品牌名称和搜索词不能为空");
  if (findBrandByName(name)) throw new Error("品牌已存在");
  const createdAt = nowIso();
  const result = db
    .prepare("INSERT INTO brands (name, query, brand_group, sort_order, active, created_at) VALUES (?, ?, ?, ?, 1, ?)")
    .run(name, query, brandGroup, nextBrandSortOrder(), createdAt);
  return db.prepare("SELECT * FROM brands WHERE id = ?").get(result.lastInsertRowid) as BrandRow;
}

export function ensureBrand(input: { name: string; query?: string; brandGroup?: string }) {
  const name = normalizeSpace(input.name);
  const query = normalizeSpace(input.query || input.name);
  const brandGroup = parseBrandGroup(input.brandGroup);
  if (!name || !query) return null;
  const existing = findBrandByName(name);
  if (existing) return existing;
  const createdAt = nowIso();
  const result = db
    .prepare("INSERT INTO brands (name, query, brand_group, sort_order, active, created_at) VALUES (?, ?, ?, ?, 1, ?)")
    .run(name, query, brandGroup, nextBrandSortOrder(), createdAt);
  return db.prepare("SELECT * FROM brands WHERE id = ?").get(result.lastInsertRowid) as BrandRow;
}

export function updateBrand(brandId: number, input: { name: string; query?: string; brandGroup?: string }) {
  const existing = db.prepare("SELECT * FROM brands WHERE id = ?").get(brandId) as BrandRow | undefined;
  if (!existing) throw new Error("品牌不存在");
  const name = normalizeSpace(input.name);
  const query = normalizeSpace(input.query || input.name);
  const brandGroup = parseBrandGroup(input.brandGroup);
  if (!name || !query) throw new Error("品牌名称和搜索词不能为空");
  const duplicate = findBrandByName(name);
  if (duplicate && duplicate.id !== brandId) throw new Error("品牌已存在");

  const transaction = db.transaction(() => {
    db.prepare("UPDATE brands SET name = ?, query = ?, brand_group = ? WHERE id = ?").run(name, query, brandGroup, brandId);
    if (existing.name !== name) {
      db.prepare("UPDATE products SET brand = ? WHERE brand = ?").run(name, existing.name);
    }
  });
  transaction();
  return db.prepare("SELECT * FROM brands WHERE id = ?").get(brandId) as BrandRow;
}

export function deleteBrand(brandId: number) {
  const brand = db.prepare("SELECT id, name, sort_order FROM brands WHERE id = ?").get(brandId) as
    | { id: number; name: string; sort_order: number }
    | undefined;
  if (!brand) throw new Error("品牌不存在");
  const running = (db.prepare("SELECT COUNT(*) AS count FROM crawl_runs WHERE brand_id = ? AND status = 'running'").get(brandId) as {
    count: number;
  }).count;
  if (running > 0) throw new Error("运行中的品牌抓取不能删除");

  const counts = {
    deletedRuns: (db.prepare("SELECT COUNT(*) AS count FROM crawl_runs WHERE brand_id = ?").get(brandId) as { count: number }).count,
    deletedProducts: (db.prepare("SELECT COUNT(*) AS count FROM products WHERE brand = ?").get(brand.name) as { count: number }).count,
    deletedSnapshots: (
      db
        .prepare(
          `
          SELECT COUNT(*) AS count
          FROM product_snapshots
          WHERE run_id IN (SELECT id FROM crawl_runs WHERE brand_id = ?)
             OR product_id IN (SELECT id FROM products WHERE brand = ?)
          `
        )
        .get(brandId, brand.name) as { count: number }
    ).count
  };

  const transaction = db.transaction(() => {
    db.prepare("DELETE FROM crawl_runs WHERE brand_id = ?").run(brandId);
    db.prepare("DELETE FROM products WHERE brand = ?").run(brand.name);
    db.prepare("DELETE FROM brands WHERE id = ?").run(brandId);
    db.prepare("UPDATE brands SET sort_order = sort_order - 1 WHERE sort_order > ?").run(brand.sort_order);
  });

  transaction();
  return {
    brandId,
    brandName: brand.name,
    ...counts
  };
}

export function listCategories(filters: { productCategory?: unknown } = {}) {
  const productCategory = parseProductCategory(filters.productCategory);
  const rows = productCategory
    ? db
      .prepare("SELECT * FROM categories WHERE product_category = ? ORDER BY keyword_group ASC, semrush_volume DESC, name COLLATE NOCASE ASC")
      .all(productCategory)
    : db.prepare("SELECT * FROM categories ORDER BY product_category ASC, keyword_group ASC, semrush_volume DESC, name COLLATE NOCASE ASC").all();
  return (rows as CategoryRow[]).map((category) => ({
    ...category,
    productCategory: category.product_category,
    synonyms: parseJsonArray(category.synonyms),
    negative_terms: parseJsonArray(category.negative_terms),
    negativeTerms: parseJsonArray(category.negative_terms)
  }));
}

function parseKeywordGroup(value: unknown) {
  return value === "blue" ? "blue" : "plain";
}

export function createCategory(input: { productCategory?: unknown; name: string; semrushVolume: number; synonyms?: string[] | string; negativeTerms?: string[] | string; keywordGroup?: string }) {
  const productCategory = parseProductCategory(input.productCategory) ?? DEFAULT_PRODUCT_CATEGORY;
  const name = normalizeSpace(input.name);
  const semrushVolume = Math.max(0, Math.round(Number(input.semrushVolume) || 0));
  const keywordGroup = parseKeywordGroup(input.keywordGroup);
  if (!name) throw new Error("类目名称不能为空");
  const createdAt = nowIso();
  const result = db
    .prepare("INSERT INTO categories (product_category, name, semrush_volume, synonyms, negative_terms, keyword_group, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)")
    .run(productCategory, name, semrushVolume, toJsonArray(input.synonyms), toJsonArray(input.negativeTerms), keywordGroup, createdAt);
  const row = db.prepare("SELECT * FROM categories WHERE id = ?").get(result.lastInsertRowid) as CategoryRow;
  return {
    ...row,
    productCategory: row.product_category,
    synonyms: parseJsonArray(row.synonyms),
    negative_terms: parseJsonArray(row.negative_terms),
    negativeTerms: parseJsonArray(row.negative_terms)
  };
}

export function updateCategory(categoryId: number, input: { productCategory?: unknown; name: string; semrushVolume: number; synonyms?: string[] | string; negativeTerms?: string[] | string; keywordGroup?: string }) {
  const existing = db.prepare("SELECT id FROM categories WHERE id = ?").get(categoryId);
  if (!existing) throw new Error("分析设置不存在");
  const productCategory = parseProductCategory(input.productCategory) ?? DEFAULT_PRODUCT_CATEGORY;
  const name = normalizeSpace(input.name);
  const semrushVolume = Math.max(0, Math.round(Number(input.semrushVolume) || 0));
  const keywordGroup = parseKeywordGroup(input.keywordGroup);
  if (!name) throw new Error("类目名称不能为空");
  db.prepare("UPDATE categories SET product_category = ?, name = ?, semrush_volume = ?, synonyms = ?, negative_terms = ?, keyword_group = ? WHERE id = ?").run(
    productCategory,
    name,
    semrushVolume,
    toJsonArray(input.synonyms),
    toJsonArray(input.negativeTerms),
    keywordGroup,
    categoryId
  );
  const row = db.prepare("SELECT * FROM categories WHERE id = ?").get(categoryId) as CategoryRow;
  return {
    ...row,
    productCategory: row.product_category,
    synonyms: parseJsonArray(row.synonyms),
    negative_terms: parseJsonArray(row.negative_terms),
    negativeTerms: parseJsonArray(row.negative_terms)
  };
}

export function deleteCategory(categoryId: number) {
  const category = db.prepare("SELECT id, name FROM categories WHERE id = ?").get(categoryId) as
    | { id: number; name: string }
    | undefined;
  if (!category) throw new Error("类目不存在");
  db.prepare("DELETE FROM categories WHERE id = ?").run(categoryId);
  return { categoryId, categoryName: category.name };
}

function serializeAnalysisSettings(row: AnalysisSettingsRow) {
  return {
    priceMin: row.price_min,
    priceMax: row.price_max,
    updatedAt: row.updated_at
  };
}

export function getAnalysisSettings() {
  let row = db.prepare("SELECT * FROM analysis_settings WHERE id = 1").get() as AnalysisSettingsRow | undefined;
  if (!row) {
    db.prepare("INSERT INTO analysis_settings (id, price_min, price_max, updated_at) VALUES (1, ?, ?, ?)").run(
      DEFAULT_ANALYSIS_PRICE_MIN,
      DEFAULT_ANALYSIS_PRICE_MAX,
      nowIso()
    );
    row = db.prepare("SELECT * FROM analysis_settings WHERE id = 1").get() as AnalysisSettingsRow;
  }
  return serializeAnalysisSettings(row);
}

export function updateAnalysisSettings(input: { priceMin: number; priceMax: number }) {
  const priceMin = Math.max(0, Number(input.priceMin));
  const priceMax = Math.max(0, Number(input.priceMax));
  if (!Number.isFinite(priceMin) || !Number.isFinite(priceMax)) throw new Error("价格阈值必须是数字");
  if (priceMax <= priceMin) throw new Error("最高价必须大于最低价");
  db.prepare(
    `
    INSERT INTO analysis_settings (id, price_min, price_max, updated_at)
    VALUES (1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      price_min = excluded.price_min,
      price_max = excluded.price_max,
      updated_at = excluded.updated_at
    `
  ).run(priceMin, priceMax, nowIso());
  return getAnalysisSettings();
}

function serializeSerpApiKey(row: SerpApiKeyRow) {
  return {
    id: String(row.id),
    key: row.api_key,
    note: row.note || "手动添加",
    source: row.source === "env" ? "env" as const : "custom" as const
  };
}

export function listSerpApiKeys() {
  return (db.prepare("SELECT * FROM serpapi_keys WHERE active = 1 ORDER BY id ASC").all() as SerpApiKeyRow[]).map(serializeSerpApiKey);
}

export function syncEnvSerpApiKeys(envKeys: string[]) {
  const cleanKeys = envKeys
    .map((key) => key.trim())
    .filter(Boolean)
    .filter((key, index, all) => all.indexOf(key) === index);
  const now = nowIso();
  const selectByKey = db.prepare("SELECT * FROM serpapi_keys WHERE api_key = ?");
  const insertEnvKey = db.prepare(
    "INSERT INTO serpapi_keys (api_key, note, source, active, created_at, updated_at) VALUES (?, ?, 'env', 1, ?, ?)"
  );
  const markEnvKey = db.prepare("UPDATE serpapi_keys SET source = 'env', updated_at = ? WHERE id = ? AND source != 'env'");

  for (const [index, key] of cleanKeys.entries()) {
    const existing = selectByKey.get(key) as SerpApiKeyRow | undefined;
    if (!existing) {
      insertEnvKey.run(key, index === 0 ? "当前使用" : `备用 Key ${index}`, now, now);
    } else if (existing.source !== "env") {
      markEnvKey.run(now, existing.id);
    }
  }

  const rows = db.prepare("SELECT * FROM serpapi_keys WHERE active = 1 ORDER BY id ASC").all() as SerpApiKeyRow[];
  const envOrder = new Map(cleanKeys.map((key, index) => [key, index]));
  return rows
    .sort((left, right) => {
      const leftEnvIndex = envOrder.get(left.api_key);
      const rightEnvIndex = envOrder.get(right.api_key);
      if (leftEnvIndex !== undefined && rightEnvIndex !== undefined) return leftEnvIndex - rightEnvIndex;
      if (leftEnvIndex !== undefined) return -1;
      if (rightEnvIndex !== undefined) return 1;
      return left.id - right.id;
    })
    .map(serializeSerpApiKey);
}

export function createSerpApiKey(input: { key: string; note?: string }) {
  const apiKey = input.key.trim();
  const note = normalizeSpace(input.note || "手动添加") || "手动添加";
  if (!apiKey) throw new Error("SerpApi Key 不能为空");

  const existing = db.prepare("SELECT * FROM serpapi_keys WHERE api_key = ?").get(apiKey) as SerpApiKeyRow | undefined;
  if (existing) {
    db.prepare("UPDATE serpapi_keys SET note = ?, active = 1, updated_at = ? WHERE id = ?").run(note, nowIso(), existing.id);
    return serializeSerpApiKey(db.prepare("SELECT * FROM serpapi_keys WHERE id = ?").get(existing.id) as SerpApiKeyRow);
  }

  const now = nowIso();
  const result = db
    .prepare("INSERT INTO serpapi_keys (api_key, note, source, active, created_at, updated_at) VALUES (?, ?, 'custom', 1, ?, ?)")
    .run(apiKey, note, now, now);
  return serializeSerpApiKey(db.prepare("SELECT * FROM serpapi_keys WHERE id = ?").get(result.lastInsertRowid) as SerpApiKeyRow);
}

export function updateSerpApiKey(serpApiKeyId: number, input: { note: string }) {
  const row = db.prepare("SELECT * FROM serpapi_keys WHERE id = ?").get(serpApiKeyId) as SerpApiKeyRow | undefined;
  if (!row) throw new Error("SerpApi Key 不存在");
  const note = normalizeSpace(input.note) || "手动添加";
  db.prepare("UPDATE serpapi_keys SET note = ?, updated_at = ? WHERE id = ?").run(note, nowIso(), serpApiKeyId);
  return serializeSerpApiKey(db.prepare("SELECT * FROM serpapi_keys WHERE id = ?").get(serpApiKeyId) as SerpApiKeyRow);
}

export function deleteSerpApiKey(serpApiKeyId: number) {
  const row = db.prepare("SELECT * FROM serpapi_keys WHERE id = ?").get(serpApiKeyId) as SerpApiKeyRow | undefined;
  if (!row) throw new Error("SerpApi Key 不存在");
  if (row.source === "env") {
    db.prepare("UPDATE serpapi_keys SET active = 0, updated_at = ? WHERE id = ?").run(nowIso(), serpApiKeyId);
  } else {
    db.prepare("DELETE FROM serpapi_keys WHERE id = ?").run(serpApiKeyId);
  }
  return { id: String(row.id), deleted: true };
}

export function listRuns(filters: { productCategory?: unknown; page?: unknown; pageSize?: unknown } = {}) {
  const page = parsePositiveInt(filters.page, 1, 10000);
  const pageSize = parsePositiveInt(filters.pageSize, 20, 200);
  const productCategory = parseProductCategory(filters.productCategory);
  const whereSql = productCategory ? "WHERE crawl_runs.product_category = @productCategory" : "";
  const params: Record<string, unknown> = {
    limit: pageSize,
    offset: (page - 1) * pageSize
  };
  if (productCategory) params.productCategory = productCategory;
  const rows = db
    .prepare(
      `
      SELECT crawl_runs.*, COALESCE(brands.name, '关键词直搜') AS brand_name
      FROM crawl_runs
      LEFT JOIN brands ON brands.id = crawl_runs.brand_id
      ${whereSql}
      ORDER BY crawl_runs.started_at DESC
      LIMIT @limit OFFSET @offset
      `
    )
    .all(params);
  const total = (db.prepare(`SELECT COUNT(*) AS count FROM crawl_runs ${whereSql}`).get(params) as { count: number }).count;
  return { rows, total, page, pageSize };
}

export function startRun(input: { brandId?: number | null; productCategory?: unknown; provider: string; query: string; pages: number; region?: "US" | "AU" }) {
  const startedAt = nowIso();
  const region = input.region ?? "US";
  const productCategory = parseProductCategory(input.productCategory) ?? DEFAULT_PRODUCT_CATEGORY;
  const result = db
    .prepare(
      `
      INSERT INTO crawl_runs (brand_id, product_category, provider, region, query, pages, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, 'running', ?)
      `
    )
    .run(input.brandId ?? null, productCategory, input.provider, region, input.query, input.pages, startedAt);
  return Number(result.lastInsertRowid);
}

export function finishRun(
  runId: number,
  input: {
    status: "completed" | "failed";
    rawCount?: number;
    uniqueCandidateCount?: number;
    totalFound?: number;
    totalSaved?: number;
    adsSkipped?: number;
    error?: string;
  }
) {
  db.prepare(
    `
    UPDATE crawl_runs
    SET status = @status,
        finished_at = @finishedAt,
        raw_count = @rawCount,
        unique_candidate_count = @uniqueCandidateCount,
        total_found = @totalFound,
        total_saved = @totalSaved,
        ads_skipped = @adsSkipped,
        error = @error
    WHERE id = @runId
    `
  ).run({
    runId,
    status: input.status,
    finishedAt: nowIso(),
    rawCount: input.rawCount ?? 0,
    uniqueCandidateCount: input.uniqueCandidateCount ?? input.totalFound ?? 0,
    totalFound: input.totalFound ?? 0,
    totalSaved: input.totalSaved ?? 0,
    adsSkipped: input.adsSkipped ?? 0,
    error: input.error ?? null
  });
}

export function deleteRun(runId: number) {
  const run = db.prepare("SELECT id, status FROM crawl_runs WHERE id = ?").get(runId) as
    | { id: number; status: string }
    | undefined;
  if (!run) throw new Error("抓取记录不存在");
  if (run.status === "running") throw new Error("运行中的抓取不能删除");

  const affectedProductIds = (
    db.prepare("SELECT DISTINCT product_id FROM product_snapshots WHERE run_id = ?").all(runId) as { product_id: number }[]
  ).map((row) => row.product_id);
  const snapshotCount = (db.prepare("SELECT COUNT(*) AS count FROM product_snapshots WHERE run_id = ?").get(runId) as { count: number }).count;

  const deleteTransaction = db.transaction(() => {
    db.prepare("DELETE FROM crawl_runs WHERE id = ?").run(runId);

    let deletedProducts = 0;
    let updatedProducts = 0;
    const snapshotCountForProduct = db.prepare("SELECT COUNT(*) AS count FROM product_snapshots WHERE product_id = ?");
    const productBounds = db.prepare("SELECT MIN(captured_at) AS firstSeenAt, MAX(captured_at) AS lastSeenAt FROM product_snapshots WHERE product_id = ?");
    const latestSnapshot = db.prepare(`
      SELECT title, merchant, product_link, google_shopping_link, image_url
      FROM product_snapshots
      WHERE product_id = ?
      ORDER BY captured_at DESC, id DESC
      LIMIT 1
    `);
    const updateProduct = db.prepare(`
      UPDATE products
      SET title = @title,
          normalized_title = @normalizedTitle,
          merchant = @merchant,
          product_link = @productLink,
          google_shopping_link = @googleShoppingLink,
          image_url = @imageUrl,
          first_seen_at = @firstSeenAt,
          last_seen_at = @lastSeenAt
      WHERE id = @productId
    `);
    const deleteProduct = db.prepare("DELETE FROM products WHERE id = ?");

    for (const productId of affectedProductIds) {
      const remaining = (snapshotCountForProduct.get(productId) as { count: number }).count;
      if (remaining === 0) {
        deleteProduct.run(productId);
        deletedProducts += 1;
        continue;
      }

      const bounds = productBounds.get(productId) as { firstSeenAt: string; lastSeenAt: string };
      const latest = latestSnapshot.get(productId) as
        | {
            title: string;
            merchant: string | null;
            product_link: string | null;
            google_shopping_link: string | null;
            image_url: string | null;
          }
        | undefined;
      if (latest) {
        updateProduct.run({
          productId,
          title: normalizeSpace(latest.title),
          normalizedTitle: normalizeSpace(latest.title).toLowerCase(),
          merchant: cleanMerchant(latest.merchant),
          productLink: latest.product_link ?? null,
          googleShoppingLink: latest.google_shopping_link ?? null,
          imageUrl: cleanImageUrl(latest.image_url),
          firstSeenAt: bounds.firstSeenAt,
          lastSeenAt: bounds.lastSeenAt
        });
        updatedProducts += 1;
      }
    }

    return {
      runId,
      deletedSnapshots: snapshotCount,
      deletedProducts,
      updatedProducts
    };
  });

  return deleteTransaction();
}

function stableProductKey(item: ScrapedProduct, brandName: string) {
  if (item.googleProductId) return `google:${item.googleProductId}`;
  if (item.productCode) return `${brandName.toLowerCase()}:code:${item.productCode}`;
  if (item.sku) return `${brandName.toLowerCase()}:sku:${item.sku}`;
  if (item.offerId) return `${brandName.toLowerCase()}:offer:${item.offerId}`;
  const title = normalizeSpace(item.title).toLowerCase();
  const merchant = cleanMerchant(item.merchant)?.toLowerCase() ?? "";
  return `${brandName.toLowerCase()}:hash:${stableHash(
    [title, merchant, nullableString(item.productLink)].filter(Boolean).join("|").toLowerCase()
  )}`;
}

function cleanMerchant(value: unknown) {
  const merchant = nullableString(value);
  if (!merchant || /^\$[0-9]/.test(merchant)) return null;
  if (/^usually\s+\$/i.test(merchant)) return null;
  return merchant;
}

function cleanImageUrl(value: unknown) {
  const imageUrl = nullableString(value);
  if (!imageUrl || /favicon/i.test(imageUrl)) return null;
  if (!/^https?:\/\//i.test(imageUrl)) return null;
  return imageUrl;
}

function discoveredBrandName(value: unknown) {
  const brand = nullableString(value);
  if (!brand) return null;
  const normalized = normalizeSpace(brand);
  if (!normalized || normalized.length > 80) return null;
  if (/^(unknown|n\/a|na|generic|unbranded)$/i.test(normalized)) return null;
  return normalized;
}

export function saveScrapedProducts(runId: number, brandName: string, items: ScrapedProduct[], options: { autoCreateBrands?: boolean } = {}) {
  const now = nowIso();
  const insertProduct = db.prepare(`
    INSERT INTO products (
      stable_key, google_product_id, offer_id, sku, product_code, brand, title, normalized_title,
      merchant, product_link, google_shopping_link, image_url, first_seen_at, last_seen_at
    )
    VALUES (
      @stableKey, @googleProductId, @offerId, @sku, @productCode, @brand, @title, @normalizedTitle,
      @merchant, @productLink, @googleShoppingLink, @imageUrl, @now, @now
    )
    ON CONFLICT(stable_key) DO UPDATE SET
      google_product_id = COALESCE(excluded.google_product_id, products.google_product_id),
      offer_id = COALESCE(excluded.offer_id, products.offer_id),
      sku = COALESCE(excluded.sku, products.sku),
      product_code = COALESCE(excluded.product_code, products.product_code),
      title = excluded.title,
      normalized_title = excluded.normalized_title,
      merchant = COALESCE(excluded.merchant, products.merchant),
      product_link = COALESCE(excluded.product_link, products.product_link),
      google_shopping_link = COALESCE(excluded.google_shopping_link, products.google_shopping_link),
      image_url = COALESCE(excluded.image_url, products.image_url),
      last_seen_at = excluded.last_seen_at
  `);

  const getProductId = db.prepare("SELECT id FROM products WHERE stable_key = ?");
  const getExistingProductKey = db.prepare(`
    SELECT stable_key
    FROM products
    WHERE brand = @brand
      AND normalized_title = @normalizedTitle
      AND COALESCE(merchant, '') = COALESCE(@merchant, '')
    ORDER BY last_seen_at DESC, id DESC
    LIMIT 1
  `);
  const insertSnapshot = db.prepare(`
    INSERT INTO product_snapshots (
      product_id, run_id, captured_at, title, price, currency, original_price, discount_amount,
      discount_percent, rating, review_count, merchant, product_link, google_shopping_link,
      image_url, source_payload
    )
    VALUES (
      @productId, @runId, @capturedAt, @title, @price, @currency, @originalPrice, @discountAmount,
      @discountPercent, @rating, @reviewCount, @merchant, @productLink, @googleShoppingLink,
      @imageUrl, @sourcePayload
    )
  `);

  const seen = new Set<string>();
  const transaction = db.transaction(() => {
    let saved = 0;
    for (const item of items) {
      if (item.isAd || !item.title || !isDiamondRingProduct(item)) continue;
      const discoveredBrand = options.autoCreateBrands ? discoveredBrandName(item.brand) : null;
      let productBrand = brandName;
      if (discoveredBrand) {
        productBrand = ensureBrand({ name: discoveredBrand, brandGroup: "plain" })?.name ?? discoveredBrand;
      }
      const merchant = cleanMerchant(item.merchant);
      const normalizedTitle = normalizeSpace(item.title).toLowerCase();
      const hasStrongKey = Boolean(item.googleProductId || item.productCode || item.sku || item.offerId);
      const existingProduct = hasStrongKey
        ? undefined
        : (getExistingProductKey.get({
            brand: productBrand,
            normalizedTitle,
            merchant
          }) as { stable_key: string } | undefined);
      const stableKey = existingProduct?.stable_key ?? stableProductKey(item, productBrand);
      if (seen.has(stableKey)) continue;
      seen.add(stableKey);

      const payload = {
        stableKey,
        googleProductId: item.googleProductId ?? null,
        offerId: item.offerId ?? null,
        sku: item.sku ?? null,
        productCode: item.productCode ?? null,
        brand: productBrand,
        title: normalizeSpace(item.title),
        normalizedTitle,
        merchant,
        productLink: item.productLink ?? null,
        googleShoppingLink: item.googleShoppingLink ?? null,
        imageUrl: cleanImageUrl(item.imageUrl),
        now
      };
      insertProduct.run(payload);
      const row = getProductId.get(stableKey) as { id: number };
      insertSnapshot.run({
        productId: row.id,
        runId,
        capturedAt: now,
        title: payload.title,
        price: item.price ?? null,
        currency: item.currency ?? null,
        originalPrice: item.originalPrice ?? null,
        discountAmount: item.discountAmount ?? null,
        discountPercent: item.discountPercent ?? null,
        rating: item.rating ?? null,
        reviewCount: item.reviewCount ?? null,
        merchant: payload.merchant,
        productLink: item.productLink ?? null,
        googleShoppingLink: item.googleShoppingLink ?? null,
        imageUrl: item.imageUrl ?? null,
        sourcePayload: JSON.stringify(item.raw ?? {})
      });
      saved += 1;
    }
    return saved;
  });

  return transaction();
}

export function listProducts(filters: ProductFilters) {
  const query = buildProductQuery(filters);
  const rows = db.prepare(latestProductsSql(query.whereSql, query.sortSql, true, query.latestWhereSql)).all(query.params);
  const totalRow = db
    .prepare(
      `
      WITH latest AS (
        SELECT *
        FROM (
          SELECT
            product_snapshots.*,
            crawl_runs.region,
            crawl_runs.product_category,
            ROW_NUMBER() OVER (PARTITION BY product_id ORDER BY product_snapshots.captured_at DESC, product_snapshots.id DESC) AS rn
          FROM product_snapshots
          JOIN crawl_runs ON crawl_runs.id = product_snapshots.run_id
          ${query.latestWhereSql}
        )
        WHERE rn = 1
      )
      SELECT COUNT(*) as count
      FROM products p
      LEFT JOIN latest ON latest.product_id = p.id
      ${query.whereSql}
      `
    )
    .get(query.params) as { count: number };

  return { rows, total: totalRow.count, page: query.page, pageSize: query.pageSize };
}

export function exportProducts(filters: ProductFilters) {
  const query = buildProductQuery(filters);
  const rows = db.prepare(latestProductsSql(query.whereSql, query.sortSql, false, query.latestWhereSql)).all(query.params);
  return {
    exportedAt: new Date().toISOString(),
    total: rows.length,
    rows
  };
}

export function getProduct(productId: number, filters: Pick<ProductFilters, "productCategory" | "region"> = {}) {
  const product = db.prepare("SELECT * FROM products WHERE id = ?").get(productId);
  if (!product) return null;
  const params: Record<string, unknown> = { productId };
  const region = parseRegion(filters.region);
  const regionWhere = region ? "AND crawl_runs.region = @region" : "";
  if (region) params.region = region;
  const productCategory = parseProductCategory(filters.productCategory);
  const productCategoryWhere = productCategory ? "AND crawl_runs.product_category = @productCategory" : "";
  if (productCategory) params.productCategory = productCategory;
  const snapshots = db
    .prepare(
      `
      SELECT product_snapshots.*, crawl_runs.started_at, crawl_runs.provider, crawl_runs.query, crawl_runs.region, crawl_runs.product_category
      FROM product_snapshots
      JOIN crawl_runs ON crawl_runs.id = product_snapshots.run_id
      WHERE product_snapshots.product_id = @productId
        ${regionWhere}
        ${productCategoryWhere}
      ORDER BY product_snapshots.captured_at DESC, product_snapshots.id DESC
      `
    )
    .all(params);
  return { product, snapshots };
}

type CategoryMatchInput = {
  product_category?: ProductCategoryKey | string;
  name: string;
  synonyms?: string | string[];
  negative_terms?: string | string[];
  negativeTerms?: string[];
};

function categoryTerms(category: CategoryMatchInput): string[] {
  const synonyms = Array.isArray(category.synonyms) ? category.synonyms : parseJsonArray(category.synonyms);
  return [category.name, ...synonyms]
    .map((term) => normalizeSpace(term).toLowerCase())
    .filter(Boolean)
    .filter((term, index, all) => all.indexOf(term) === index);
}

function categoryNegativeTerms(category: CategoryMatchInput): string[] {
  const negativeTerms = Array.isArray(category.negativeTerms)
    ? category.negativeTerms
    : Array.isArray(category.negative_terms)
      ? category.negative_terms
      : parseJsonArray(category.negative_terms);
  return negativeTerms
    .map((term) => normalizeSpace(term).toLowerCase())
    .filter(Boolean)
    .filter((term, index, all) => all.indexOf(term) === index);
}

function escapedRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function demandTermFromKeyword(term: string, productCategory: unknown) {
  const config = productCategoryConfig(productCategory);
  const removableTerms = [
    config.queryTerm,
    ...config.matchTerms,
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
    .map((value) => normalizeSpace(value).toLowerCase())
    .filter(Boolean)
    .filter((value, index, all) => all.indexOf(value) === index)
    .sort((left, right) => right.length - left.length);

  let demandTerm = normalizeSpace(term).toLowerCase();
  for (const removable of removableTerms) {
    demandTerm = demandTerm.replace(new RegExp(`\\b${escapedRegExp(removable)}\\b`, "gi"), " ");
  }
  return normalizeSpace(demandTerm).toLowerCase();
}

function categoryDemandTerms(category: CategoryMatchInput): string[] {
  return categoryTerms(category)
    .map((term) => demandTermFromKeyword(term, category.product_category))
    .filter(Boolean)
    .filter((term, index, all) => all.indexOf(term) === index);
}

function titleMatchesCategory(title: string, category: CategoryRow) {
  if (categoryNegativeTerms(category).some((term) => title.includes(term))) return false;
  const config = productCategoryConfig(category.product_category);
  if ((config.excludedTerms ?? []).some((term) => title.includes(term))) return false;
  if (!config.matchTerms.some((term) => title.includes(term))) return false;
  const terms = categoryDemandTerms(category);
  return terms.length === 0 || terms.some((term) => title.includes(term));
}

function categoryWhere(category: CategoryMatchInput, params: Record<string, unknown>) {
  const config = productCategoryConfig(category.product_category);
  const terms = categoryDemandTerms(category);
  const negativeTerms = categoryNegativeTerms(category);
  const excludedTerms = config.excludedTerms ?? [];
  const matchSql = config.matchTerms
    .map((term, index) => {
      const key = `categoryMatch${index}`;
      params[key] = `%${escapeLike(term)}%`;
      return `p.normalized_title LIKE @${key} ESCAPE '\\'`;
    })
    .join(" OR ");
  const termSql = terms.length
    ? terms
    .map((term, index) => {
      const key = `categoryTerm${index}`;
      params[key] = `%${escapeLike(term)}%`;
      return `p.normalized_title LIKE @${key} ESCAPE '\\'`;
    })
    .join(" OR ")
    : "1 = 1";
  const negativeSql = negativeTerms.length
    ? `AND NOT (${negativeTerms
        .map((term, index) => {
          const key = `categoryNegative${index}`;
          params[key] = `%${escapeLike(term)}%`;
          return `p.normalized_title LIKE @${key} ESCAPE '\\'`;
        })
        .join(" OR ")})`
    : "";
  const excludedSql = excludedTerms.length
    ? `AND NOT (${excludedTerms
        .map((term, index) => {
          const key = `categoryExcluded${index}`;
          params[key] = `%${escapeLike(term)}%`;
          return `p.normalized_title LIKE @${key} ESCAPE '\\'`;
        })
        .join(" OR ")})`
    : "";
  return `(${matchSql}) AND (${termSql}) ${negativeSql} ${excludedSql}`;
}

function analysisScope(filters: Pick<ProductFilters, "brand" | "brands" | "productCategory" | "region">, params: Record<string, unknown>) {
  const where: string[] = [];
  const latestWhere: string[] = [];
  const region = parseRegion(filters.region);
  if (region) {
    latestWhere.push("crawl_runs.region = @region");
    where.push("latest.id IS NOT NULL");
    params.region = region;
  }

  const productCategory = parseProductCategory(filters.productCategory);
  if (productCategory) {
    latestWhere.push("crawl_runs.product_category = @productCategory");
    where.push("latest.id IS NOT NULL");
    params.productCategory = productCategory;
  }

  const brands = [...parseStringList(filters.brands), ...parseStringList(filters.brand)]
    .filter((item, index, all) => all.indexOf(item) === index);
  if (brands.length > 0) {
    const placeholders = brands.map((_, index) => `@analysisBrand${index}`);
    where.push(`p.brand IN (${placeholders.join(", ")})`);
    brands.forEach((brand, index) => {
      params[`analysisBrand${index}`] = brand;
    });
  }

  return {
    whereSql: where.length ? `AND ${where.join(" AND ")}` : "",
    latestWhereSql: latestWhere.length ? `WHERE ${latestWhere.join(" AND ")}` : ""
  };
}

export function listAnalysis(filters: Pick<ProductFilters, "brand" | "brands" | "productCategory" | "region"> = {}) {
  const productCategory = parseProductCategory(filters.productCategory) ?? DEFAULT_PRODUCT_CATEGORY;
  const categories = db
    .prepare("SELECT * FROM categories WHERE active = 1 AND product_category = ? ORDER BY name COLLATE NOCASE ASC")
    .all(productCategory) as CategoryRow[];
  const settings = getAnalysisSettings();
  const params: Record<string, unknown> = { productCategory };
  const region = parseRegion(filters.region);
  const brands = [...parseStringList(filters.brands), ...parseStringList(filters.brand)]
    .filter((item, index, all) => all.indexOf(item) === index);
  const where: string[] = [];
  const latestWhereParts = ["crawl_runs.product_category = @productCategory"];
  if (region) {
    latestWhereParts.push("crawl_runs.region = @region");
    params.region = region;
  }
  where.push("latest.id IS NOT NULL");
  if (brands.length > 0) {
    const placeholders = brands.map((_, index) => `@analysisBrand${index}`);
    where.push(`p.brand IN (${placeholders.join(", ")})`);
    brands.forEach((brand, index) => {
      params[`analysisBrand${index}`] = brand;
    });
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const latestWhere = `WHERE ${latestWhereParts.join(" AND ")}`;
  const rows = db
    .prepare(
      `
      WITH latest AS (
        SELECT *
        FROM (
          SELECT
            product_snapshots.id,
            product_snapshots.product_id,
            product_snapshots.price,
            crawl_runs.product_category,
            ROW_NUMBER() OVER (
              PARTITION BY product_snapshots.product_id
              ORDER BY product_snapshots.captured_at DESC, product_snapshots.id DESC
            ) AS rn
          FROM product_snapshots
          JOIN crawl_runs ON crawl_runs.id = product_snapshots.run_id
          ${latestWhere}
        )
        WHERE rn = 1
      )
      SELECT p.id, p.normalized_title, p.brand, latest.id AS snapshot_id, latest.price
      FROM products p
      LEFT JOIN latest ON latest.product_id = p.id
      ${whereSql}
      `
    )
    .all(params) as Array<{ id: number; normalized_title: string | null; brand: string; snapshot_id: number | null; price: number | null }>;

  return categories.map((category) => {
    const negativeTerms = categoryNegativeTerms(category);
    let matchedCount = 0;
    let priceOutlierCount = 0;
    let priceSum = 0;
    const prices: number[] = [];

    for (const row of rows) {
      const title = row.normalized_title ?? "";
      if (!titleMatchesCategory(title, category)) continue;
      matchedCount += 1;
      if (row.price === null || row.price === undefined) continue;
      if (row.price < settings.priceMin || row.price > settings.priceMax) {
        priceOutlierCount += 1;
        continue;
      }
      priceSum += row.price;
      prices.push(row.price);
    }

    prices.sort((left, right) => left - right);
    const avgPrice = prices.length ? priceSum / prices.length : null;
    const medianPrice = prices.length
      ? prices.length % 2 === 1
        ? prices[(prices.length - 1) / 2]
        : (prices[prices.length / 2 - 1] + prices[prices.length / 2]) / 2
      : null;

    return {
      id: category.id,
      productCategory: category.product_category,
      name: category.name,
      semrushVolume: category.semrush_volume,
      synonyms: parseJsonArray(category.synonyms),
      negativeTerms,
      matchedCount,
      scarcityCoefficient: matchedCount > 0 ? category.semrush_volume / matchedCount : null,
      avgPrice,
      medianPrice,
      priceOutlierCount,
      terms: categoryDemandTerms(category)
    };
  });
}

export function getCategoryMatches(categoryId: number, filters: ProductFilters) {
  const category = db.prepare("SELECT * FROM categories WHERE id = ?").get(categoryId) as CategoryRow | undefined;
  if (!category) return null;
  const params: Record<string, unknown> = {};
  const matchWhere = `(${categoryWhere(category, params)})`;
  const query = buildProductQuery({ ...filters, productCategory: category.product_category }, [matchWhere], params);
  const rows = db.prepare(latestProductsSql(query.whereSql, query.sortSql, true, query.latestWhereSql)).all(query.params);
  const total = db
    .prepare(
      `
      WITH latest AS (
        SELECT *
        FROM (
          SELECT
            product_snapshots.*,
            crawl_runs.region,
            crawl_runs.product_category,
            ROW_NUMBER() OVER (PARTITION BY product_id ORDER BY product_snapshots.captured_at DESC, product_snapshots.id DESC) AS rn
          FROM product_snapshots
          JOIN crawl_runs ON crawl_runs.id = product_snapshots.run_id
          ${query.latestWhereSql}
        )
        WHERE rn = 1
      )
      SELECT COUNT(*) as count
      FROM products p
      LEFT JOIN latest ON latest.product_id = p.id
      ${query.whereSql}
      `
    )
    .get(query.params) as { count: number };
  return {
    category: {
      ...category,
      productCategory: category.product_category,
      synonyms: parseJsonArray(category.synonyms),
      negative_terms: categoryNegativeTerms(category),
      negativeTerms: categoryNegativeTerms(category),
      terms: categoryDemandTerms(category)
    },
    rows,
    total: total.count,
    page: query.page,
    pageSize: query.pageSize
  };
}

function normalizeLocation(value: string) {
  return normalizeSpace(value).toLowerCase();
}

function storeQueryWithResults(query: unknown) {
  if (!query) return { query: null, stores: [] };
  const row = query as Record<string, unknown> & { id: number };
  const stores = db
    .prepare("SELECT * FROM product_store_results WHERE query_id = ? ORDER BY position ASC, id ASC")
    .all(row.id);
  return { query: row, stores };
}

export function getProductStoreQuery(productId: number, filters: { region?: unknown; location?: unknown } = {}) {
  const region = parseRegion(filters.region) ?? "US";
  const location = nullableString(filters.location);
  const product = db.prepare("SELECT id FROM products WHERE id = ?").get(productId);
  if (!product) return null;

  if (location) {
    const query = db
      .prepare(
        `
        SELECT *
        FROM product_store_queries
        WHERE product_id = @productId
          AND region = @region
          AND normalized_location = @normalizedLocation
        LIMIT 1
        `
      )
      .get({ productId, region, normalizedLocation: normalizeLocation(location) });
    return storeQueryWithResults(query);
  }

  const query = db
    .prepare(
      `
      SELECT *
      FROM product_store_queries
      WHERE product_id = @productId
        AND region = @region
      ORDER BY requested_at DESC, id DESC
      LIMIT 1
      `
    )
    .get({ productId, region });
  return storeQueryWithResults(query);
}

export function latestProductStorePayload(productId: number, regionInput: unknown) {
  const region = parseRegion(regionInput) ?? "US";
  const row = db
    .prepare(
      `
      SELECT product_snapshots.source_payload, product_snapshots.google_shopping_link, products.google_shopping_link AS product_google_link
      FROM product_snapshots
      JOIN crawl_runs ON crawl_runs.id = product_snapshots.run_id
      JOIN products ON products.id = product_snapshots.product_id
      WHERE product_snapshots.product_id = @productId
        AND crawl_runs.region = @region
      ORDER BY product_snapshots.captured_at DESC, product_snapshots.id DESC
      LIMIT 1
      `
    )
    .get({ productId, region }) as
    | { source_payload: string | null; google_shopping_link: string | null; product_google_link: string | null }
    | undefined;
  return row ? { ...row, region } : null;
}

export function saveProductStoreQuery(input: {
  productId: number;
  region: "US" | "AU";
  location: string;
  provider: string;
  sourceUrl?: string | null;
  sourcePayload?: unknown;
  stores: StoreResultInput[];
}) {
  const location = normalizeSpace(input.location);
  if (!location) throw new Error("位置不能为空");
  const normalizedLocation = normalizeLocation(location);
  const requestedAt = nowIso();
  const transaction = db.transaction(() => {
    db.prepare(
      `
      INSERT INTO product_store_queries (
        product_id, region, location, normalized_location, provider, source_url,
        source_payload, status, store_count, error, requested_at
      )
      VALUES (
        @productId, @region, @location, @normalizedLocation, @provider, @sourceUrl,
        @sourcePayload, 'completed', @storeCount, NULL, @requestedAt
      )
      ON CONFLICT(product_id, region, normalized_location) DO UPDATE SET
        location = excluded.location,
        provider = excluded.provider,
        source_url = excluded.source_url,
        source_payload = excluded.source_payload,
        status = excluded.status,
        store_count = excluded.store_count,
        error = NULL,
        requested_at = excluded.requested_at
      `
    ).run({
      productId: input.productId,
      region: input.region,
      location,
      normalizedLocation,
      provider: input.provider,
      sourceUrl: input.sourceUrl ?? null,
      sourcePayload: JSON.stringify(input.sourcePayload ?? {}),
      storeCount: input.stores.length,
      requestedAt
    });

    const query = db
      .prepare(
        `
        SELECT id
        FROM product_store_queries
        WHERE product_id = @productId
          AND region = @region
          AND normalized_location = @normalizedLocation
        LIMIT 1
        `
      )
      .get({ productId: input.productId, region: input.region, normalizedLocation }) as { id: number };

    db.prepare("DELETE FROM product_store_results WHERE query_id = ?").run(query.id);
    const insertStore = db.prepare(
      `
      INSERT INTO product_store_results (
        query_id, position, name, title, address, distance, phone, hours, link, logo, price, currency, original_price,
        rating, review_count, availability, shipping, total, source_payload
      )
      VALUES (
        @queryId, @position, @name, @title, @address, @distance, @phone, @hours, @link, @logo, @price, @currency, @originalPrice,
        @rating, @reviewCount, @availability, @shipping, @total, @sourcePayload
      )
      `
    );
    input.stores.forEach((store, index) => {
      insertStore.run({
        queryId: query.id,
        position: store.position ?? index + 1,
        name: normalizeSpace(store.name),
        title: store.title ?? null,
        address: store.address ?? null,
        distance: store.distance ?? null,
        phone: store.phone ?? null,
        hours: store.hours ?? null,
        link: store.link ?? null,
        logo: store.logo ?? null,
        price: store.price ?? null,
        currency: store.currency ?? null,
        originalPrice: store.originalPrice ?? null,
        rating: store.rating ?? null,
        reviewCount: store.reviewCount ?? null,
        availability: store.availability ?? null,
        shipping: store.shipping ?? null,
        total: store.total ?? null,
        sourcePayload: JSON.stringify(store.sourcePayload ?? {})
      });
    });

    return getProductStoreQuery(input.productId, { region: input.region, location });
  });

  return transaction();
}
