export type ScrapedProduct = {
  title: string;
  brand?: string | null;
  price?: number | null;
  currency?: string | null;
  originalPrice?: number | null;
  discountAmount?: number | null;
  discountPercent?: number | null;
  rating?: number | null;
  reviewCount?: number | null;
  sku?: string | null;
  productCode?: string | null;
  googleProductId?: string | null;
  offerId?: string | null;
  merchant?: string | null;
  productLink?: string | null;
  googleShoppingLink?: string | null;
  imageUrl?: string | null;
  isAd?: boolean;
  position?: number | null;
  raw?: unknown;
};

export type ScrapeRequest = {
  query: string;
  brandName: string;
  pages: number;
  region: "US" | "AU";
  serpApiKey?: string;
};

export type ScrapeResult = {
  provider: string;
  items: ScrapedProduct[];
  adsSkipped: number;
  rawCount: number;
  uniqueCandidateCount?: number;
};

export type Scraper = {
  provider: string;
  scrape(request: ScrapeRequest): Promise<ScrapeResult>;
};
