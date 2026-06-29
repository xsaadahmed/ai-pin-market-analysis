/**
 * Standalone sanity check for src/indicators.ts — no network, no deps.
 * Run with: npx tsx scripts/test-indicators.ts
 */
import { sma, ema, rsi, macd, round } from "../src/indicators.js";

function assert(cond: boolean, msg: string) {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exitCode = 1;
  } else {
    console.log(`OK:   ${msg}`);
  }
}

// Synthetic uptrend: 60 days, drifting up with noise.
const uptrend: number[] = [];
let price = 100;
for (let i = 0; i < 60; i++) {
  price += 0.6 + Math.sin(i / 3) * 0.5;
  uptrend.push(Math.round(price * 100) / 100);
}

// Synthetic downtrend: 60 days, drifting down with noise.
const downtrend: number[] = [];
price = 100;
for (let i = 0; i < 60; i++) {
  price -= 0.6 + Math.sin(i / 3) * 0.5;
  downtrend.push(Math.round(price * 100) / 100);
}

console.log("--- Uptrend series ---");
const sma20Up = sma(uptrend, 20);
const sma50Up = sma(uptrend, 50);
const rsiUp = rsi(uptrend, 14);
const macdUp = macd(uptrend);

assert(sma20Up !== null, "SMA20 computes on a 60-point series");
assert(sma50Up !== null, "SMA50 computes on a 60-point series");
assert(rsiUp !== null && rsiUp > 50, `RSI(14) on an uptrend is > 50 (got ${round(rsiUp)})`);
assert(
  macdUp !== null && macdUp.histogram > -1,
  `MACD histogram on a steady uptrend leans non-negative (got ${round(macdUp?.histogram ?? null)})`,
);
assert(
  uptrend[uptrend.length - 1] > (sma50Up ?? Infinity),
  "Latest close is above SMA50 in an uptrend",
);

console.log("\n--- Downtrend series ---");
const sma50Down = sma(downtrend, 50);
const rsiDown = rsi(downtrend, 14);
const macdDown = macd(downtrend);

assert(rsiDown !== null && rsiDown < 50, `RSI(14) on a downtrend is < 50 (got ${round(rsiDown)})`);
assert(
  macdDown !== null && macdDown.histogram < 1,
  `MACD histogram on a steady downtrend leans non-positive (got ${round(macdDown?.histogram ?? null)})`,
);
assert(
  downtrend[downtrend.length - 1] < (sma50Down ?? -Infinity),
  "Latest close is below SMA50 in a downtrend",
);

console.log("\n--- Edge cases ---");
assert(sma([1, 2], 5) === null, "SMA returns null when there isn't enough history");
assert(rsi([1, 2, 3], 14) === null, "RSI returns null when there isn't enough history");
assert(ema([100], 12) === null || ema([100], 12) === 100, "EMA on a 1-point series doesn't throw");

console.log("\nIf everything above says OK, the indicator math is sound.");
