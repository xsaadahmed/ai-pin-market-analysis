import { analyzeSymbol, MIN_BARS_REQUIRED, type AnalyzeOptions } from "./analysis.js";
import { fetchDailyBars, SymbolNotFoundError } from "./marketData.js";
import type { MarketAnalysisResult } from "./types.js";

export { SymbolNotFoundError };

export class InsufficientHistoryError extends Error {
  constructor(symbol: string, got: number) {
    super(
      `Not enough price history for "${symbol}" to compute a reliable signal (need at least ${MIN_BARS_REQUIRED} daily bars, got ${got}).`,
    );
    this.name = "InsufficientHistoryError";
  }
}

/** Core analysis path shared by GET and POST handlers (no x402). */
export async function analyzeMarketTicker(
  symbol: string,
  options: Pick<AnalyzeOptions, "summarize"> = {},
): Promise<MarketAnalysisResult> {
  const bars = await fetchDailyBars(symbol, 120);
  if (bars.length < MIN_BARS_REQUIRED) {
    throw new InsufficientHistoryError(symbol, bars.length);
  }
  return analyzeSymbol(symbol, bars, { summarize: options.summarize });
}
