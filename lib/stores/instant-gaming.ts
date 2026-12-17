import { MIN_MATCH_SCORE, matchScore, STORE_EXCLUDE } from "@/lib/stores/match";
import type { Edition, StorePrice } from "@/lib/types";

const rateCache = new Map<string, Promise<number>>();

function getExchangeRate(from: string): Promise<number> {
  let rate = rateCache.get(from);
  if (!rate) {
    rate = fetch(`https://api.frankfurter.app/latest?from=${from}&to=BRL`, {
      signal: AbortSignal.timeout(5_000),
    })
      .then((res) => {
        if (!res.ok) throw new Error(`Exchange rate fetch failed: ${res.status}`);
        return res.json() as Promise<{ rates: { BRL: number } }>;
      })
      .then((data) => data.rates.BRL);
    // Don't cache a failure — a single bad response would otherwise wipe out
    // Instant Gaming prices for the rest of the process lifetime.
    rate.catch(() => rateCache.delete(from));
    rateCache.set(from, rate);
  }
  return rate;
}

/** Instant Gaming's product search. It replaced their Algolia index (which now
 *  404s) — the URL and parameters mirror `window.searchEngineConfig` and the
 *  `ProductSearchClient` in their site bundle. `country` makes the backend
 *  return the SKUs sold in that region (e.g. the LATAM key for BR), so it
 *  stands in for the old whitelist/blacklist filters. */
const SEARCH_URL = "https://search.instant-gaming.com/search/products";

const BROWSER_HEADERS = {
  "user-agent": "Mozilla/5.0 (X11; Linux x86_64; rv:149.0) Gecko/20100101 Firefox/149.0",
  origin: "https://www.instant-gaming.com",
  referer: "https://www.instant-gaming.com/",
  accept: "application/json",
};

export function searchUrl(query: string): string {
  return `${SEARCH_URL}?${new URLSearchParams({
    lang: "br",
    country: "BR",
    q: query.toLowerCase(),
    page: "1",
    per_page: "60",
    type: "Steam",
  }).toString()}`;
}

interface SearchDocument {
  prod_id?: number;
  name?: string;
  seo_name?: string;
  retail_currency?: string;
  currency_prices?: Partial<Record<string, number>>;
  is_dlc?: number;
}

interface SearchResponse {
  hits: { document: SearchDocument }[];
}

/** Words that may follow a game's name in an edition's listing title —
 *  "Code Vein II Deluxe Edition", "… Game of the Year Edition". Every trailing
 *  word must be one of these, so a different game that shares the prefix
 *  ("Elden Ring Nightreign Deluxe Edition") is not mistaken for an edition. */
const EDITION_WORDS = new Set(
  (
    "edition cut deluxe ultimate premium gold complete definitive standard special " +
    "collector collectors s goty game of the year director directors digital enhanced " +
    "legendary super anniversary"
  ).split(" "),
);

function words(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** The edition label of `title` relative to `baseName` ("Deluxe Edition"), or
 *  null when `title` is not that game in other packaging. */
export function editionLabel(baseName: string, title: string): string | null {
  const base = words(baseName);
  const full = words(title);
  if (full.length <= base.length) return null;
  if (base.some((w, i) => full[i] !== w)) return null;
  const extra = full.slice(base.length);
  if (!extra.every((w) => EDITION_WORDS.has(w))) return null;
  // Keep the listing's own casing: drop as many leading words as the base has.
  const label = title
    .replace(/^[^a-z0-9]*/i, "")
    .split(/\s+/)
    .slice(baseName.trim().split(/\s+/).length)
    .join(" ")
    .replace(/^[\s\-–—:]+/, "");
  return label || null;
}

function formatPrice(price: number): string {
  return `R$ ${price.toFixed(2).replace(".", ",")}`;
}

interface Candidate {
  title: string;
  price: string;
  url: string;
  score: number;
}

export async function fetchInstantGaming(name: string): Promise<StorePrice> {
  const query = name.split(" ").slice(0, 4).join(" ");

  try {
    const res = await fetch(searchUrl(query), {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { price: "N/A", url: null };

    const data: SearchResponse = await res.json();
    const docs = (data.hits ?? []).map((h) => h.document);
    if (docs.length === 0) return { price: "N/A", url: null };

    // currency_prices values are in retail_currency — convert to BRL
    const retailCurrency = docs[0]?.retail_currency ?? "EUR";
    const toBrl = await getExchangeRate(retailCurrency);

    const candidates: Candidate[] = [];
    for (const doc of docs) {
      const title = doc.name ?? "";
      if (!title) continue;
      if (doc.is_dlc === 1 || STORE_EXCLUDE.test(title)) continue;

      const priceInRetailCurrency = doc.currency_prices?.BRL;
      if (!priceInRetailCurrency || priceInRetailCurrency <= 0) continue;

      if (!doc.seo_name || !doc.prod_id) continue;
      const url = `https://www.instant-gaming.com/br/${doc.prod_id}-comprar-${doc.seo_name}/?currency=BRL`;

      const score = matchScore(name, title);
      if (score <= 0) continue;

      candidates.push({ title, price: formatPrice(priceInRetailCurrency * toBrl), url, score });
    }

    let base: Candidate | null = null;
    for (const c of candidates) {
      if (c.score >= MIN_MATCH_SCORE && (!base || c.score > base.score)) base = c;
    }
    if (!base) return { price: "N/A", url: null };

    const editions: Edition[] = [];
    for (const c of candidates) {
      if (c === base) continue;
      const label = editionLabel(base.title, c.title);
      if (label) editions.push({ name: label, price: c.price, url: c.url });
    }

    return {
      price: base.price,
      url: base.url,
      ...(editions.length > 0 ? { editions } : {}),
    };
  } catch {
    return { price: "N/A", url: null };
  }
}
