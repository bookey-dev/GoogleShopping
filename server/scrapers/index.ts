import { googleBrowserScraper } from "./googleBrowser";
import { googleHtmlScraper } from "./googleHtml";
import { serpApiScraper } from "./serpapi";
import type { Scraper } from "./types";

export function getScraper(): Scraper {
  const provider = (process.env.SCRAPER_PROVIDER ?? "auto").toLowerCase();
  if (provider === "serpapi") return serpApiScraper;
  if (provider === "google-browser") return googleBrowserScraper;
  if (provider === "google-html") return googleHtmlScraper;
  if (process.env.SERPAPI_KEY) return serpApiScraper;
  return googleBrowserScraper;
}
