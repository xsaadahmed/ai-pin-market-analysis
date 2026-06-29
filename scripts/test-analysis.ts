/**
 * Standalone sanity check for src/analysis.ts.
 * Run with: npx tsx scripts/test-analysis.ts
 */
import { analyzeSymbol, MIN_BARS_REQUIRED } from "../src/analysis.js";
import type { OhlcBar } from "../src/marketData.js";

function assert(cond: boolean, msg: string) {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exitCode = 1;
  } else {
    console.log(`OK:   ${msg}`);
  }
}

function makeBars(closes: number[]): OhlcBar[] {
  const start = new Date("2026-01-01");
  return closes.map((close, i) => {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    return {
      date: d.toISOString().slice(0, 10),
      open: close,
      high: close * 1.01,
      low: close * 0.99,
      close,
      volume: 1_000_000,
    };
  });
}

async function main() {
  // Uptrend
  const upCloses: number[] = [];
  let p = 100;
  for (let i = 0; i < 60; i++) {
    p += 0.6 + Math.sin(i / 3) * 0.3;
    upCloses.push(Math.round(p * 100) / 100);
  }
  const upResult = await analyzeSymbol("AAPL", makeBars(upCloses));
  assert(upResult.signal === "bullish", `Uptrend resolves to bullish (got ${upResult.signal})`);
  assert(upResult.confidence > 0, `Uptrend has nonzero confidence (got ${upResult.confidence})`);
  assert(upResult.symbol === "AAPL", "Symbol is uppercased in the result");
  assert(typeof upResult.summary === "string" && upResult.summary.length > 0, "Summary is a non-empty string");
  assert(upResult.disclaimer.includes("Not financial advice"), "Disclaimer is present");
  console.log("Sample uptrend result:", JSON.stringify(upResult, null, 2));

  // Downtrend
  const downCloses: number[] = [];
  p = 100;
  for (let i = 0; i < 60; i++) {
    p -= 0.6 + Math.sin(i / 3) * 0.3;
    downCloses.push(Math.round(p * 100) / 100);
  }
  const downResult = await analyzeSymbol("XYZ", makeBars(downCloses));
  assert(downResult.signal === "bearish", `Downtrend resolves to bearish (got ${downResult.signal})`);

  // Flat/choppy series should land closer to neutral
  const flatCloses = Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i / 2) * 2);
  const flatResult = await analyzeSymbol("FLAT", makeBars(flatCloses));
  console.log(`Flat/choppy series signal: ${flatResult.signal}, confidence: ${flatResult.confidence}`);

  // Not enough history should throw
  let threw = false;
  try {
    await analyzeSymbol("SHORT", makeBars(upCloses.slice(0, MIN_BARS_REQUIRED - 5)));
  } catch {
    threw = true;
  }
  assert(threw, "Throws when given fewer than MIN_BARS_REQUIRED bars");

  // Optional AI summarize hook overrides the template, and a failing hook
  // falls back gracefully instead of breaking the response.
  const aiResult = await analyzeSymbol("AAPL", makeBars(upCloses), {
    summarize: async () => "custom ai summary",
  });
  assert(aiResult.summary === "custom ai summary", "summarize hook overrides the template summary");

  const fallbackResult = await analyzeSymbol("AAPL", makeBars(upCloses), {
    summarize: async () => {
      throw new Error("simulated LLM failure");
    },
  });
  assert(
    fallbackResult.summary.length > 0 && fallbackResult.summary !== "custom ai summary",
    "A throwing summarize hook falls back to the template summary instead of failing the request",
  );

  console.log("\nIf everything above says OK, the end-to-end analysis logic is sound.");
}

main();
