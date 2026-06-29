import { sma, ema, rsi, macd, pctChange, round } from "./indicators.js";
import type { OhlcBar } from "./marketData.js";
import type { IndicatorSnapshot, MarketAnalysisResult, SignalLabel } from "./types.js";

export const DISCLAIMER =
  "Automated technical analysis generated from historical price data. Not financial advice. " +
  "Past performance does not indicate future results.";

/** Minimum bars needed for the slowest indicator (MACD: 26 + 9). */
export const MIN_BARS_REQUIRED = 35;

/**
 * Scores a set of indicators on a simple, transparent +1/-1 vote system.
 * Deliberately not a black box: every vote below maps 1:1 to a sentence
 * in the summary, so a caller (human or agent) can see exactly why the
 * signal landed where it did.
 */
function scoreIndicators(
  closes: number[],
  indicators: IndicatorSnapshot,
): { votes: number; maxVotes: number; reasons: string[] } {
  const latest = closes[closes.length - 1];
  let votes = 0;
  let maxVotes = 0;
  const reasons: string[] = [];

  if (indicators.sma20 !== null) {
    maxVotes++;
    if (latest > indicators.sma20) {
      votes++;
      reasons.push("price is above its 20-day moving average");
    } else {
      votes--;
      reasons.push("price is below its 20-day moving average");
    }
  }

  if (indicators.sma50 !== null) {
    maxVotes++;
    if (latest > indicators.sma50) {
      votes++;
      reasons.push("price is above its 50-day moving average");
    } else {
      votes--;
      reasons.push("price is below its 50-day moving average");
    }
  }

  if (indicators.macd !== null) {
    maxVotes++;
    if (indicators.macd.histogram > 0) {
      votes++;
      reasons.push("MACD histogram is positive, suggesting upward momentum");
    } else {
      votes--;
      reasons.push("MACD histogram is negative, suggesting downward momentum");
    }
  }

  if (indicators.rsi14 !== null) {
    // Deliberately a single trend-direction vote (above/below the 50
    // midline), NOT a mean-reversion vote. Mixing "RSI > 70 = bearish"
    // into the same composite as trend-following SMA/MACD votes causes
    // them to cancel out during strong, healthy trends (verified by
    // scripts/test-analysis.ts) — overbought/oversold is real signal,
    // but it's a different strategy (reversion) from the rest of this
    // composite (trend-following), so it's surfaced as color commentary
    // in `reasons` instead of fighting the vote.
    maxVotes++;
    if (indicators.rsi14 > 50) {
      votes++;
      reasons.push(`RSI at ${round(indicators.rsi14)} is above the midline`);
    } else {
      votes--;
      reasons.push(`RSI at ${round(indicators.rsi14)} is below the midline`);
    }
    if (indicators.rsi14 >= 70) {
      reasons.push("RSI is in overbought territory, which raises near-term pullback risk");
    } else if (indicators.rsi14 <= 30) {
      reasons.push("RSI is in oversold territory, which raises near-term bounce potential");
    }
  }

  return { votes, maxVotes, reasons };
}

function labelFromVotes(votes: number, maxVotes: number): SignalLabel {
  if (maxVotes === 0) return "neutral";
  const ratio = votes / maxVotes;
  if (ratio >= 0.5) return "bullish";
  if (ratio <= -0.5) return "bearish";
  return "neutral";
}

function buildTemplateSummary(
  symbol: string,
  label: SignalLabel,
  changePercent: number,
  reasons: string[],
): string {
  const direction =
    label === "bullish" ? "leans bullish" : label === "bearish" ? "leans bearish" : "is mixed/neutral";
  const moveDesc =
    changePercent >= 0
      ? `up ${round(Math.abs(changePercent))}% on the latest session`
      : `down ${round(Math.abs(changePercent))}% on the latest session`;

  const reasonText = reasons.length > 0 ? ` This is based on: ${reasons.join("; ")}.` : "";
  return `${symbol.toUpperCase()} is ${moveDesc}. The overall technical picture ${direction}.${reasonText}`;
}

export interface AnalyzeOptions {
  /** Optional async hook to replace the template summary with an LLM-generated one. */
  summarize?: (ctx: {
    symbol: string;
    label: SignalLabel;
    confidence: number;
    indicators: IndicatorSnapshot;
    price: MarketAnalysisResult["price"];
    reasons: string[];
  }) => Promise<string>;
}

export async function analyzeSymbol(
  symbol: string,
  bars: OhlcBar[],
  options: AnalyzeOptions = {},
): Promise<MarketAnalysisResult> {
  if (bars.length < MIN_BARS_REQUIRED) {
    throw new Error(
      `Not enough price history for "${symbol}" (need at least ${MIN_BARS_REQUIRED} daily bars, got ${bars.length}).`,
    );
  }

  const closes = bars.map((b) => b.close);
  const latestBar = bars[bars.length - 1];
  const prevBar = bars[bars.length - 2];

  const indicators: IndicatorSnapshot = {
    sma20: round(sma(closes, 20)),
    sma50: round(sma(closes, 50)),
    ema12: round(ema(closes, 12)),
    ema26: round(ema(closes, 26)),
    rsi14: round(rsi(closes, 14)),
    macd: (() => {
      const m = macd(closes);
      if (!m) return null;
      return { line: round(m.line)!, signal: round(m.signal)!, histogram: round(m.histogram)! };
    })(),
  };

  const { votes, maxVotes, reasons } = scoreIndicators(closes, indicators);
  const label = labelFromVotes(votes, maxVotes);
  const confidence = maxVotes === 0 ? 0 : round(Math.min(1, Math.abs(votes) / maxVotes), 2)!;

  const changePercent = round(pctChange(latestBar.close, prevBar.close))!;
  const price = {
    close: round(latestBar.close)!,
    change: round(latestBar.close - prevBar.close)!,
    changePercent,
  };

  let summary = buildTemplateSummary(symbol, label, changePercent, reasons);
  if (options.summarize) {
    try {
      summary = await options.summarize({ symbol, label, confidence, indicators, price, reasons });
    } catch (err) {
      // Never let an optional AI-summary failure break a paid response —
      // fall back to the deterministic template.
      console.error("AI summary hook failed, falling back to template summary:", err);
    }
  }

  return {
    symbol: symbol.toUpperCase(),
    asOf: latestBar.date,
    price,
    indicators,
    signal: label,
    confidence,
    summary,
    disclaimer: DISCLAIMER,
  };
}
