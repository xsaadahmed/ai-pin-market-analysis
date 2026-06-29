/**
 * Live integration test — fetches real market data from Yahoo Finance and
 * runs the full analysis pipeline. No x402 payment involved.
 *
 * Usage: npx tsx scripts/test-live-market.ts AAPL
 */
import "dotenv/config";
import { fetchDailyBars, SymbolNotFoundError } from "../src/marketData.js";
import { analyzeSymbol, MIN_BARS_REQUIRED } from "../src/analysis.js";

const symbol = process.argv[2] || "AAPL";

async function main() {
  console.log(`Fetching live daily bars for ${symbol} (provider: ${process.env.MARKET_DATA_PROVIDER || "yahoo"})...`);
  const bars = await fetchDailyBars(symbol, 120);
  console.log(`Got ${bars.length} bars; latest: ${bars[bars.length - 1].date} close=${bars[bars.length - 1].close}`);

  if (bars.length < MIN_BARS_REQUIRED) {
    console.error(`FAIL: need at least ${MIN_BARS_REQUIRED} bars`);
    process.exit(1);
  }

  const result = await analyzeSymbol(symbol, bars);
  console.log("\nLive analysis result:\n", JSON.stringify(result, null, 2));
  console.log("\nOK: live market data + analysis pipeline succeeded.");
}

main().catch((err) => {
  if (err instanceof SymbolNotFoundError) {
    console.error(`FAIL: ${err.message}`);
  } else {
    console.error("FAIL:", err);
  }
  process.exit(1);
});
