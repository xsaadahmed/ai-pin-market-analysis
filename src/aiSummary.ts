/**
 * Optional AI-generated summary layer.
 *
 * This is intentionally OFF by default. The deterministic template in
 * analysis.ts already produces a correct, fast, free summary. Set
 * ANTHROPIC_API_KEY to upgrade the `summary` field to natural-language
 * commentary written by Claude — but the model is only ever given the
 * already-computed indicator values and told to narrate them, never
 * asked to invent its own numbers. If the API call fails or times out,
 * analyzeSymbol() (see analysis.ts) silently falls back to the template.
 */
import type { IndicatorSnapshot, MarketAnalysisResult, SignalLabel } from "./types.js";

const ANTHROPIC_API_URL = "https://api.anthropic.com/v1/messages";
const DEFAULT_MODEL = "claude-haiku-4-5-20251001"; // cheap + fast, good fit for a $0.05-0.10 priced call

export interface SummarizeContext {
  symbol: string;
  label: SignalLabel;
  confidence: number;
  indicators: IndicatorSnapshot;
  price: MarketAnalysisResult["price"];
  reasons: string[];
}

/**
 * Builds a summarize() function bound to an API key, for use as the
 * `summarize` option passed to analyzeSymbol(). Returns undefined if no
 * key is configured, so callers can do:
 *
 *   const summarize = buildAiSummarizer(process.env.ANTHROPIC_API_KEY);
 *   await analyzeSymbol(symbol, bars, { summarize });
 */
export function buildAiSummarizer(
  apiKey: string | undefined,
  model = process.env.ANTHROPIC_MODEL || DEFAULT_MODEL,
): ((ctx: SummarizeContext) => Promise<string>) | undefined {
  if (!apiKey) return undefined;

  return async (ctx: SummarizeContext): Promise<string> => {
    const prompt = buildPrompt(ctx);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);

    try {
      const res = await fetch(ANTHROPIC_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          max_tokens: 220,
          messages: [{ role: "user", content: prompt }],
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`Anthropic API returned HTTP ${res.status}`);
      }

      const data = (await res.json()) as {
        content?: Array<{ type: string; text?: string }>;
      };
      const text = (data.content ?? [])
        .filter((block) => block.type === "text")
        .map((block) => block.text ?? "")
        .join("\n")
        .trim();

      if (!text) throw new Error("Anthropic API returned no text content");
      return text;
    } finally {
      clearTimeout(timeout);
    }
  };
}

function buildPrompt(ctx: SummarizeContext): string {
  return [
    "You are writing a short market-commentary blurb for an automated trading-signal API.",
    "Use ONLY the numbers given below — do not invent, estimate, or look up any other data.",
    "Write 2-3 plain-English sentences a trader could read in a few seconds.",
    "Do not give investment advice or tell the reader what to do; describe what the indicators show.",
    "",
    `Symbol: ${ctx.symbol}`,
    `Latest close: $${ctx.price.close} (${ctx.price.changePercent >= 0 ? "+" : ""}${ctx.price.changePercent}% vs prior session)`,
    `Composite signal: ${ctx.label} (confidence ${Math.round(ctx.confidence * 100)}%)`,
    `SMA20: ${ctx.indicators.sma20}, SMA50: ${ctx.indicators.sma50}`,
    `RSI14: ${ctx.indicators.rsi14}`,
    `MACD line/signal/histogram: ${ctx.indicators.macd?.line}/${ctx.indicators.macd?.signal}/${ctx.indicators.macd?.histogram}`,
    `Contributing factors: ${ctx.reasons.join("; ")}`,
  ].join("\n");
}
