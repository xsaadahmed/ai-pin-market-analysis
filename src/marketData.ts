/**
 * Market data layer.
 *
 * Default provider: Yahoo Finance's unofficial chart endpoint
 * (query1.finance.yahoo.com) — free, no API key, returns JSON. Switched to
 * this as the default after live testing showed Stooq's CSV download now
 * sits behind bot verification for server-side requests (no API key fixes
 * it on its own; see STOOQ_API_KEY below if you already have one).
 *
 * Both providers implement the same OhlcBar[] shape, so indicators.ts and
 * analysis.ts never need to know which one is in use. Set
 * MARKET_DATA_PROVIDER=stooq to switch back.
 */

export interface OhlcBar {
  date: string; // YYYY-MM-DD
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export class SymbolNotFoundError extends Error {
  constructor(symbol: string) {
    super(`No data returned for symbol "${symbol}". Check the ticker is valid.`);
    this.name = "SymbolNotFoundError";
  }
}

// ---------------------------------------------------------------------------
// Yahoo Finance chart API (default) — no API key required
// ---------------------------------------------------------------------------

const DEFAULT_YAHOO_CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart/";

function yahooChartBaseUrl(): string {
  return process.env.YAHOO_CHART_URL_OVERRIDE || DEFAULT_YAHOO_CHART_URL;
}

function fetchTimeoutMs(): number {
  return Number(process.env.MARKET_DATA_FETCH_TIMEOUT_MS || 15_000);
}

interface YahooChartResponse {
  chart: {
    result: Array<{
      timestamp: number[];
      indicators: {
        quote: Array<{
          open: Array<number | null>;
          high: Array<number | null>;
          low: Array<number | null>;
          close: Array<number | null>;
          volume: Array<number | null>;
        }>;
      };
    }> | null;
    error: { code: string; description: string } | null;
  };
}

/**
 * Parses the Yahoo chart API's JSON body into OhlcBar[].
 * Pure function — easy to unit test with a fixture object, no network.
 * Filters out any bar with a null close (Yahoo leaves gaps for holidays /
 * partial days rather than omitting the timestamp entirely).
 */
export function parseYahooChart(data: YahooChartResponse): OhlcBar[] {
  const result = data?.chart?.result?.[0];
  if (!result) return [];

  const { timestamp } = result;
  const quote = result.indicators?.quote?.[0];
  if (!timestamp || !quote) return [];

  const bars: OhlcBar[] = [];
  for (let i = 0; i < timestamp.length; i++) {
    const close = quote.close[i];
    if (close === null || close === undefined) continue;
    bars.push({
      date: new Date(timestamp[i] * 1000).toISOString().slice(0, 10),
      open: quote.open[i] ?? close,
      high: quote.high[i] ?? close,
      low: quote.low[i] ?? close,
      close,
      volume: quote.volume[i] ?? 0,
    });
  }
  return bars;
}

async function fetchDailyBarsYahoo(symbol: string, days: number): Promise<OhlcBar[]> {
  const range = days > 200 ? "2y" : days > 80 ? "1y" : "6mo";
  const url = `${yahooChartBaseUrl()}${encodeURIComponent(symbol.trim().toUpperCase())}?range=${range}&interval=1d`;

  const controller = new AbortController();
  const timeoutMs = fetchTimeoutMs();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (compatible; ai-pin-market-analysis/1.0; +https://ai-pin.io)",
      },
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`Yahoo Finance request timed out after ${timeoutMs}ms for "${symbol}".`);
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }

  if (res.status === 404) {
    throw new SymbolNotFoundError(symbol);
  }
  if (!res.ok) {
    throw new Error(`Yahoo Finance returned HTTP ${res.status} for "${symbol}".`);
  }

  const data = (await res.json()) as YahooChartResponse;
  if (data?.chart?.error) {
    throw new SymbolNotFoundError(symbol);
  }

  const bars = parseYahooChart(data);
  if (bars.length === 0) {
    throw new SymbolNotFoundError(symbol);
  }
  return bars.slice(Math.max(0, bars.length - days));
}

// ---------------------------------------------------------------------------
// Stooq (alternate provider) — free daily CSV, now requires STOOQ_API_KEY
// for server-side requests (their bot-verification kicked in after this
// project was first built without one). Get a key from
// https://stooq.com/q/d/?s=aapl.us&get_apikey
// ---------------------------------------------------------------------------

const STOOQ_BASE_URL = "https://stooq.com/q/d/l/";

/**
 * Parses Stooq's daily CSV format:
 *   Date,Open,High,Low,Close,Volume
 *   2026-01-02,185.6,187.1,184.9,186.4,52345600
 *
 * Pure function — easy to unit test with a fixture string, no network.
 */
export function parseStooqCsv(csv: string): OhlcBar[] {
  const lines = csv.trim().split("\n");
  if (lines.length < 2) return [];

  const header = lines[0].toLowerCase();
  if (!header.startsWith("date,open,high,low,close")) {
    // Stooq returns a single line like "No data" (or an HTML/JS
    // bot-verification page) for unknown symbols / unauthenticated requests.
    return [];
  }

  const bars: OhlcBar[] = [];
  for (const line of lines.slice(1)) {
    const parts = line.split(",");
    if (parts.length < 6) continue;
    const [date, open, high, low, close, volume] = parts;
    if (!date || close === "" || isNaN(Number(close))) continue;
    bars.push({
      date,
      open: Number(open),
      high: Number(high),
      low: Number(low),
      close: Number(close),
      volume: Number(volume),
    });
  }
  return bars;
}

/**
 * Normalizes a user-supplied ticker into Stooq's symbol format.
 * Stooq wants a market suffix (".us", ".uk", etc). We default bare
 * tickers to US equities since that's the overwhelmingly common case
 * for agent callers, and pass through anything that already has a dot.
 */
export function normalizeSymbol(input: string): string {
  const trimmed = input.trim().toLowerCase();
  if (trimmed.includes(".")) return trimmed;
  return `${trimmed}.us`;
}

async function fetchDailyBarsStooq(symbol: string, days: number): Promise<OhlcBar[]> {
  const stooqSymbol = normalizeSymbol(symbol);
  const apiKey = process.env.STOOQ_API_KEY;
  const params = new URLSearchParams({ s: stooqSymbol, i: "d" });
  if (apiKey) params.set("apikey", apiKey);

  const url = `${STOOQ_BASE_URL}?${params.toString()}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "ai-pin-market-analysis/1.0" },
  });

  if (!res.ok) {
    throw new Error(`Stooq returned HTTP ${res.status} for "${symbol}".`);
  }

  const csv = await res.text();
  const bars = parseStooqCsv(csv);

  if (bars.length === 0) {
    if (!apiKey) {
      throw new Error(
        `Stooq returned no parseable data for "${symbol}" — it now requires an API key for ` +
          `server-side requests. Set STOOQ_API_KEY in .env (get one at ` +
          `https://stooq.com/q/d/?s=${stooqSymbol}&get_apikey), or leave ` +
          `MARKET_DATA_PROVIDER unset/"yahoo" to use the no-key default instead.`,
      );
    }
    throw new SymbolNotFoundError(symbol);
  }

  return bars.slice(Math.max(0, bars.length - days));
}

// ---------------------------------------------------------------------------
// Public entry point — dispatches to whichever provider is configured
// ---------------------------------------------------------------------------

/**
 * Fetches daily OHLC bars for a symbol, oldest -> newest.
 * Throws SymbolNotFoundError if the provider has no data for it.
 */
export async function fetchDailyBars(symbol: string, days = 120): Promise<OhlcBar[]> {
  const provider = (process.env.MARKET_DATA_PROVIDER || "yahoo").toLowerCase();
  if (provider === "stooq") {
    return fetchDailyBarsStooq(symbol, days);
  }
  return fetchDailyBarsYahoo(symbol, days);
}
