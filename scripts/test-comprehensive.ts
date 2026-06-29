/**
 * Full integration test suite — run with: npm run test:all
 *
 * Covers: build, unit tests, analysis contract, live market data,
 * error paths, HTTP server (400/402), Bazaar metadata, production dist smoke.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

import { analyzeSymbol, MIN_BARS_REQUIRED } from "../src/analysis.js";
import { buildAiSummarizer } from "../src/aiSummary.js";
import { sma, ema, rsi, macd, round } from "../src/indicators.js";
import { fetchDailyBars, parseYahooChart, SymbolNotFoundError } from "../src/marketData.js";
import type { MarketAnalysisResult, SignalLabel } from "../src/types.js";

const TEST_PORT = Number(process.env.TEST_PORT || 3099);
const TEST_BASE = `http://127.0.0.1:${TEST_PORT}`;
const TEST_WALLET = "0xAdB29EDb951001bFb3Ab9211f2E27f22DD8Aba2F";

let failures = 0;
let passes = 0;

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`  FAIL: ${msg}`);
    failures++;
  } else {
    console.log(`  OK:   ${msg}`);
    passes++;
  }
}

function section(title: string): void {
  console.log(`\n=== ${title} ===`);
}

function runNpmScript(script: string): boolean {
  const r = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", script], {
    stdio: "inherit",
    shell: true,
    cwd: process.cwd(),
  });
  return r.status === 0;
}

function validateResult(result: MarketAnalysisResult, label: string): void {
  const signals: SignalLabel[] = ["bullish", "bearish", "neutral"];
  assert(signals.includes(result.signal), `${label}: signal is a valid enum`);
  assert(result.confidence >= 0 && result.confidence <= 1, `${label}: confidence in [0,1]`);
  assert(result.symbol === result.symbol.toUpperCase(), `${label}: symbol uppercased`);
  assert(/^\d{4}-\d{2}-\d{2}$/.test(result.asOf), `${label}: asOf is YYYY-MM-DD`);
  assert(typeof result.price.close === "number" && result.price.close > 0, `${label}: price.close is positive`);
  assert(typeof result.summary === "string" && result.summary.length > 10, `${label}: summary is non-trivial`);
  assert(result.disclaimer.toLowerCase().includes("not financial advice"), `${label}: disclaimer present`);
  assert(
    result.indicators.sma20 !== null && result.indicators.rsi14 !== null,
    `${label}: core indicators computed`,
  );
}

async function waitForServer(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await sleep(300);
  }
  throw new Error(`Server at ${url} did not become ready within ${timeoutMs}ms`);
}

async function startTestServer(): Promise<ChildProcess> {
  const env = {
    ...process.env,
    PORT: String(TEST_PORT),
    WALLET_ADDRESS: TEST_WALLET,
    PUBLIC_BASE_URL: TEST_BASE,
    ANTHROPIC_API_KEY: "", // deterministic summaries during HTTP tests
  };
  const child = spawn(process.platform === "win32" ? "npx.cmd" : "npx", ["tsx", "src/server.ts"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    shell: true,
    cwd: process.cwd(),
  });
  child.stdout?.on("data", (d) => process.stdout.write(`[server] ${d}`));
  child.stderr?.on("data", (d) => process.stderr.write(`[server] ${d}`));
  await waitForServer(`${TEST_BASE}/`);
  return child;
}

function stopServer(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.killed) return resolve();
    child.on("exit", () => resolve());
    child.kill();
    setTimeout(() => {
      if (!child.killed) child.kill("SIGKILL");
      resolve();
    }, 3000).unref();
  });
}

async function testBuild(): Promise<void> {
  section("TypeScript build");
  const r = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build"], {
    stdio: "inherit",
    shell: true,
  });
  assert(r.status === 0, "npm run build exits 0");
}

async function testUnitScripts(): Promise<void> {
  section("Existing unit test scripts");
  assert(runNpmScript("test:indicators"), "test:indicators passes");
  assert(runNpmScript("test:market-data"), "test:market-data passes");
  assert(runNpmScript("test:analysis"), "test:analysis passes");
}

async function testIndicatorEdgeCases(): Promise<void> {
  section("Indicator edge cases");
  const flat = Array.from({ length: 60 }, () => 100);
  assert(sma(flat, 20) === 100, "SMA of flat series equals constant");
  assert(rsi(flat, 14) === null || rsi(flat, 14)! <= 100, "RSI on flat series does not throw");
  const macdFlat = macd(flat);
  assert(macdFlat !== null, "MACD computes on 60 flat bars");
  assert(round(1.234, 2) === 1.23, "round() truncates to 2 decimal places");
  assert(ema([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 12) !== null, "EMA at exact period boundary works");
}

async function testYahooParserEdgeCases(): Promise<void> {
  section("Yahoo parser edge cases");
  const empty = parseYahooChart({ chart: { result: null, error: null } } as never);
  assert(empty.length === 0, "null result -> empty bars");
  const gap = parseYahooChart({
    chart: {
      result: [
        {
          timestamp: [1, 2],
          indicators: { quote: [{ open: [1, null], high: [1, null], low: [1, null], close: [1, null], volume: [0, 0] }] },
        },
      ],
      error: null,
    },
  } as never);
  assert(gap.length === 1, "null close rows skipped");
}

async function testAiSummarizerConfig(): Promise<void> {
  section("AI summarizer config");
  assert(buildAiSummarizer(undefined) === undefined, "no API key -> no summarizer");
  assert(typeof buildAiSummarizer("sk-test-fake") === "function", "API key -> summarizer function");
}

async function testAnalysisContract(): Promise<void> {
  section("Analysis contract (synthetic bars)");
  const closes: number[] = [];
  let p = 50;
  for (let i = 0; i < 60; i++) {
    p += 0.4;
    closes.push(Math.round(p * 100) / 100);
  }
  const bars = closes.map((close, i) => ({
    date: `2026-01-${String(i + 1).padStart(2, "0")}`,
    open: close,
    high: close * 1.01,
    low: close * 0.99,
    close,
    volume: 1_000_000,
  }));
  const result = await analyzeSymbol("test", bars);
  validateResult(result, "synthetic");
}

async function testLiveMarketMultiSymbol(): Promise<void> {
  section("Live market data (Yahoo)");
  for (const sym of ["AAPL", "MSFT", "SPY"]) {
    try {
      const bars = await fetchDailyBars(sym, 120);
      assert(bars.length >= MIN_BARS_REQUIRED, `${sym}: fetched >= ${MIN_BARS_REQUIRED} bars (got ${bars.length})`);
      for (let i = 1; i < bars.length; i++) {
        if (bars[i].date < bars[i - 1].date) {
          assert(false, `${sym}: bars not sorted by date at index ${i}`);
          break;
        }
      }
      assert(true, `${sym}: bars sorted by date`);
      const result = await analyzeSymbol(sym, bars);
      validateResult(result, sym);
      console.log(`  ${sym}: signal=${result.signal} confidence=${result.confidence} close=${result.price.close}`);
    } catch (err) {
      assert(false, `${sym}: live fetch failed — ${err instanceof Error ? err.message : err}`);
    }
  }
}

async function testLiveErrorPaths(): Promise<void> {
  section("Live error paths");
  let notFound = false;
  try {
    await fetchDailyBars("ZZZZNOTAREALTICKER999", 60);
  } catch (err) {
    notFound = err instanceof SymbolNotFoundError;
  }
  assert(notFound, "invalid ticker throws SymbolNotFoundError");

  const shortCloses = Array.from({ length: 10 }, (_, i) => 100 + i);
  const shortBars = shortCloses.map((close, i) => ({
    date: `2026-01-${String(i + 1).padStart(2, "0")}`,
    open: close,
    high: close,
    low: close,
    close,
    volume: 1,
  }));
  let shortThrew = false;
  try {
    await analyzeSymbol("SHORT", shortBars);
  } catch {
    shortThrew = true;
  }
  assert(shortThrew, "analyzeSymbol throws on insufficient history");
}

async function testHttpServer(): Promise<void> {
  section("HTTP server integration");
  const child = await startTestServer();
  try {
    const health = await fetch(`${TEST_BASE}/`);
    assert(health.status === 200, "GET / returns 200");
    const healthJson = (await health.json()) as { status: string; routes: string[] };
    assert(healthJson.status === "ok", "GET / status is ok");
    assert(healthJson.routes.length === 2, "GET / lists both routes");

    const noSymGet = await fetch(`${TEST_BASE}/market-analysis`);
    assert(noSymGet.status === 400, "GET without symbol -> 400");
    const noSymBody = (await noSymGet.json()) as { error: string };
    assert(noSymBody.error.includes("symbol"), "GET 400 mentions symbol");

    const noSymPost = await fetch(`${TEST_BASE}/market-analysis`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert(noSymPost.status === 400, "POST without symbol/ticker -> 400");

    const emptySym = await fetch(`${TEST_BASE}/market-analysis?symbol=%20%20`);
    assert(emptySym.status === 400, "GET with whitespace-only symbol -> 400");

    const paidGet = await fetch(`${TEST_BASE}/market-analysis?symbol=AAPL`);
    assert(paidGet.status === 402, "GET with symbol -> 402 Payment Required");

    const paidPostSym = await fetch(`${TEST_BASE}/market-analysis`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbol: "AAPL" }),
    });
    assert(paidPostSym.status === 402, "POST with symbol -> 402");

    const paidPostTicker = await fetch(`${TEST_BASE}/market-analysis`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticker: "MSFT" }),
    });
    assert(paidPostTicker.status === 402, "POST with ticker alias -> 402");

    const paymentHeader = paidGet.headers.get("payment-required");
    assert(!!paymentHeader, "402 response includes payment-required header");
    if (paymentHeader) {
      const decoded = JSON.parse(Buffer.from(paymentHeader, "base64").toString("utf8")) as {
        resource?: { serviceName?: string; tags?: string[] };
        extensions?: { bazaar?: { info?: unknown; schema?: unknown } };
        accepts?: Array<{ payTo?: string; amount?: string }>;
      };
      assert(decoded.resource?.serviceName?.includes("AI Pin") ?? false, "Bazaar serviceName includes AI Pin");
      assert(decoded.resource?.tags?.includes("ai-pin") ?? false, "Bazaar tags include ai-pin");
      assert(!!decoded.extensions?.bazaar?.info, "Bazaar extension info present");
      assert(!!decoded.extensions?.bazaar?.schema, "Bazaar extension schema present");
      assert(decoded.accepts?.[0]?.payTo === TEST_WALLET, "payTo matches test wallet");
      assert(decoded.accepts?.[0]?.amount === "80000", "price is $0.08 USDC (80000 micro-units)");
    }
  } finally {
    await stopServer(child);
  }
}

async function testProductionDist(): Promise<void> {
  section("Production dist smoke");
  assert(runNpmScript("build"), "re-build before dist smoke");

  const child = spawn(process.execPath, ["dist/src/server.js"], {
    env: {
      ...process.env,
      PORT: String(TEST_PORT + 1),
      WALLET_ADDRESS: TEST_WALLET,
      PUBLIC_BASE_URL: `http://127.0.0.1:${TEST_PORT + 1}`,
      ANTHROPIC_API_KEY: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
    cwd: process.cwd(),
  });

  try {
    await waitForServer(`http://127.0.0.1:${TEST_PORT + 1}/`);
    const res = await fetch(`http://127.0.0.1:${TEST_PORT + 1}/market-analysis?symbol=AAPL`);
    assert(res.status === 402, "dist/server.js serves x402-protected route");
  } finally {
    await stopServer(child);
  }
}

async function main(): Promise<void> {
  console.log("AI Pin Market Analysis — comprehensive test suite\n");

  await testBuild();
  await testUnitScripts();
  await testIndicatorEdgeCases();
  await testYahooParserEdgeCases();
  await testAiSummarizerConfig();
  await testAnalysisContract();
  await testLiveMarketMultiSymbol();
  await testLiveErrorPaths();
  await testHttpServer();
  await testProductionDist();

  console.log(`\n========================================`);
  console.log(`Results: ${passes} passed, ${failures} failed`);
  console.log(`========================================\n`);

  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  console.error("Comprehensive test suite crashed:", err);
  process.exit(1);
});
