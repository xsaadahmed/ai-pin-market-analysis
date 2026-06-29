/**
 * Standalone sanity check for src/marketData.ts's parsers.
 * Run with: npx tsx scripts/test-market-data.ts
 */
import { parseStooqCsv, parseYahooChart, normalizeSymbol } from "../src/marketData.js";

function assert(cond: boolean, msg: string) {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exitCode = 1;
  } else {
    console.log(`OK:   ${msg}`);
  }
}

// --- Yahoo chart JSON parser (default provider) ---

const yahooFixture = {
  chart: {
    result: [
      {
        timestamp: [1750550400, 1750636800, 1750723200, 1750809600, 1750896000],
        indicators: {
          quote: [
            {
              open: [192.1, 193.1, 191.5, 190.3, 190.0],
              high: [193.4, 194.2, 192.0, 191.1, 192.8],
              low: [191.8, 192.5, 189.9, 188.7, 189.5],
              close: [193.05, 191.4, 190.1, 189.95, 192.35],
              volume: [48213000, 51022000, 60112000, 55001000, 49887000],
            },
          ],
        },
      },
    ],
    error: null,
  },
};

const yahooBars = parseYahooChart(yahooFixture as any);
assert(yahooBars.length === 5, `Parses 5 bars from a Yahoo chart fixture (got ${yahooBars.length})`);
assert(yahooBars[4].close === 192.35, `Last bar close parses correctly (got ${yahooBars[4].close})`);
assert(/^\d{4}-\d{2}-\d{2}$/.test(yahooBars[0].date), `Date is formatted as YYYY-MM-DD (got ${yahooBars[0].date})`);

const yahooWithGap = {
  chart: {
    result: [
      {
        timestamp: [1750550400, 1750636800, 1750723200],
        indicators: {
          quote: [
            {
              open: [192.1, null, 191.5],
              high: [193.4, null, 192.0],
              low: [191.8, null, 189.9],
              close: [193.05, null, 190.1],
              volume: [48213000, null, 60112000],
            },
          ],
        },
      },
    ],
    error: null,
  },
};
const yahooGapBars = parseYahooChart(yahooWithGap as any);
assert(yahooGapBars.length === 2, `A null-close bar (gap day) is skipped, not crashed on (got ${yahooGapBars.length} bars)`);

const yahooEmpty = { chart: { result: null, error: { code: "Not Found", description: "No data found" } } };
assert(parseYahooChart(yahooEmpty as any).length === 0, "Unknown-symbol Yahoo response parses to an empty array");
assert(parseYahooChart({} as any).length === 0, "Malformed/empty Yahoo response doesn't throw, parses to empty array");

// --- Stooq CSV parser (alternate provider) ---

const goodCsv = `Date,Open,High,Low,Close,Volume
2026-06-22,192.10,193.40,191.80,193.05,48213000
2026-06-23,193.10,194.20,192.50,191.40,51022000
2026-06-24,191.50,192.00,189.90,190.10,60112000
2026-06-25,190.30,191.10,188.70,189.95,55001000
2026-06-26,190.00,192.80,189.50,192.35,49887000`;

const bars = parseStooqCsv(goodCsv);
assert(bars.length === 5, `Parses 5 data rows (got ${bars.length})`);
assert(bars[0].date === "2026-06-22", "First row date parses correctly");
assert(bars[4].close === 192.35, `Last row close parses correctly (got ${bars[4].close})`);
assert(bars[4].volume === 49887000, "Volume parses as a number, not a string");

const noDataCsv = `No data`;
assert(parseStooqCsv(noDataCsv).length === 0, "Unknown-symbol response parses to an empty array");
assert(parseStooqCsv("").length === 0, "Empty string parses to an empty array");

assert(normalizeSymbol("aapl") === "aapl.us", 'Bare ticker "aapl" -> "aapl.us"');
assert(normalizeSymbol("AAPL") === "aapl.us", "Normalization lowercases the ticker");
assert(normalizeSymbol("aapl.us") === "aapl.us", "Already-suffixed ticker passes through unchanged");
assert(normalizeSymbol("7203.jp") === "7203.jp", "Non-US suffixed ticker passes through unchanged");

console.log("\nIf everything above says OK, both providers' parsing logic is sound.");
