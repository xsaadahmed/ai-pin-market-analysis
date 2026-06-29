export interface IndicatorSnapshot {
  sma20: number | null;
  sma50: number | null;
  ema12: number | null;
  ema26: number | null;
  rsi14: number | null;
  macd: { line: number; signal: number; histogram: number } | null;
}

export type SignalLabel = "bullish" | "bearish" | "neutral";

export interface MarketAnalysisResult {
  symbol: string;
  asOf: string;
  price: {
    close: number;
    change: number;
    changePercent: number;
  };
  indicators: IndicatorSnapshot;
  signal: SignalLabel;
  confidence: number; // 0..1
  summary: string;
  disclaimer: string;
}
