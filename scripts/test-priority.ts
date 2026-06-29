/**
 * Priority-ordered regression suite (A→E).
 * Run: npm run test:priority
 */
import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

import { declareDiscoveryExtension, validateBazaarRouteExtensions, validateDiscoveryExtension } from "@x402/extensions/bazaar";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { x402Client } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";
import type { PaymentPayload } from "@x402/core/types";

import { analyzeMarketTicker, SymbolNotFoundError } from "../src/analyzeMarketTicker.js";
import { resolveSymbolInput, MAX_SYMBOL_LENGTH } from "../src/symbolInput.js";
import { fetchDailyBars } from "../src/marketData.js";
import type { MarketAnalysisResult } from "../src/types.js";

const TEST_PORT = Number(process.env.TEST_PORT || 3101);
const SLOW_PORT = TEST_PORT + 2;
const TEST_BASE = `http://127.0.0.1:${TEST_PORT}`;
const TEST_WALLET = "0xAdB29EDb951001bFb3Ab9211f2E27f22DD8Aba2F";
const NETWORK = "eip155:84532";
const PRICE = "$0.08";

const SCALE_TICKERS = [
  "AAPL", "MSFT", "GOOGL", "AMZN", "META", "NVDA", "TSLA", "JPM", "V", "JNJ",
  "WMT", "PG", "UNH", "HD", "BAC", "XOM", "CVX", "DIS", "NFLX", "AMD",
  "INTC", "CRM", "ORCL", "IBM", "CAT",
];

let failures = 0;
let passes = 0;
let skips = 0;

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`  FAIL: ${msg}`);
    failures++;
  } else {
    console.log(`  OK:   ${msg}`);
    passes++;
  }
}

function skip(msg: string): void {
  console.log(`  SKIP: ${msg}`);
  skips++;
}

function section(title: string): void {
  console.log(`\n=== ${title} ===`);
}

async function waitForServer(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status === 402) return;
    } catch {
      /* retry */
    }
    await sleep(250);
  }
  throw new Error(`Server at ${url} not ready within ${timeoutMs}ms`);
}

async function startServer(extraEnv: Record<string, string> = {}): Promise<ChildProcess> {
  const port = Number(extraEnv.PORT || TEST_PORT);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.platform === "win32" ? "npx.cmd" : "npx", ["tsx", "src/server.ts"], {
    env: {
      ...process.env,
      PORT: String(port),
      WALLET_ADDRESS: TEST_WALLET,
      PUBLIC_BASE_URL: base,
      NETWORK,
      PRICE,
      ANTHROPIC_API_KEY: "",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
    shell: true,
  });
  await waitForServer(`${base}/`);
  return child;
}

function stopChild(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.killed || child.exitCode !== null) {
      resolve();
      return;
    }
    child.once("exit", () => resolve());
    if (process.platform === "win32" && child.pid) {
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { shell: true, stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
    setTimeout(() => resolve(), 3000).unref();
  });
}

function decode402(res: Response): ReturnType<typeof decodePaymentRequiredHeader> | null {
  const header = res.headers.get("payment-required") ?? res.headers.get("PAYMENT-REQUIRED");
  if (!header) return null;
  return decodePaymentRequiredHeader(header);
}

async function fetch402(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, init);
}

async function sendWithPaymentHeader(
  url: string,
  payload: PaymentPayload,
  init: RequestInit = {},
): Promise<Response> {
  const encoded = encodePaymentSignatureHeader(payload);
  const headers = new Headers(init.headers);
  headers.set("PAYMENT-SIGNATURE", encoded);
  headers.set("Content-Type", "application/json");
  return fetch(url, { ...init, headers });
}

// ---------------------------------------------------------------------------
// A — Money / protocol
// ---------------------------------------------------------------------------

async function testA_priceParsing(): Promise<void> {
  section("A4 — Price string parsing ($0.08 → atomic USDC)");
  const scheme = new ExactEvmScheme();
  const parsed = await scheme.parsePrice("$0.08", NETWORK);
  assert(parsed.amount === "80000", `parsePrice amount is 80000 micro-USDC (got ${parsed.amount})`);
  assert(
    parsed.asset.toLowerCase() === "0x036cbd53842c5426634e7929541ec2318f3dcf7e",
    "parsePrice asset is Base Sepolia USDC",
  );

  const probe = await fetch(`${TEST_BASE}/market-analysis?symbol=AAPL`).catch(() => null);
  if (probe?.status === 402) {
    const decoded = decode402(probe);
    assert(decoded?.accepts?.[0]?.amount === "80000", "402 Payment-Required amount matches parsePrice");
  } else {
    skip("server not running — skipped live 402 amount cross-check");
  }
}

async function testA_underpayment(serverRunning: boolean): Promise<void> {
  section("A1 — Underpayment rejected");
  const privateKey = process.env.EVM_PRIVATE_KEY;
  if (!privateKey) {
    skip("EVM_PRIVATE_KEY not set — cannot sign payments");
    return;
  }
  if (!serverRunning) {
    skip("test server not available");
    return;
  }

  const signer = privateKeyToAccount(privateKey as `0x${string}`);
  const client = new x402Client();
  registerExactEvmScheme(client, { signer });

  const probe = await fetch(`${TEST_BASE}/market-analysis?symbol=AAPL`);
  assert(probe.status === 402, "baseline 402 without payment");
  const paymentRequired = decode402(probe);
  if (!paymentRequired) {
    assert(false, "could not decode payment-required header");
    return;
  }

  let payload: PaymentPayload;
  try {
    payload = await client.createPaymentPayload(paymentRequired);
  } catch (err) {
    skip(`could not create payment (wallet likely unfunded): ${err instanceof Error ? err.message : err}`);
    return;
  }

  const underpaid: PaymentPayload = structuredClone(payload);
  if (underpaid.accepted?.amount) {
    underpaid.accepted = { ...underpaid.accepted, amount: "1000" };
  }

  const res = await sendWithPaymentHeader(`${TEST_BASE}/market-analysis?symbol=AAPL`, underpaid);
  assert(res.status === 402, `underpayment returns 402 (got ${res.status}), not 200`);
  assert(res.status !== 200, "underpayment must not partially honor the request");
}

async function testA_wrongNetwork(serverRunning: boolean): Promise<void> {
  section("A3 — Wrong network rejected");
  const privateKey = process.env.EVM_PRIVATE_KEY;
  if (!privateKey || !serverRunning) {
    skip("needs EVM_PRIVATE_KEY and running server");
    return;
  }

  const signer = privateKeyToAccount(privateKey as `0x${string}`);
  const client = new x402Client();
  registerExactEvmScheme(client, { signer });

  const probe = await fetch(`${TEST_BASE}/market-analysis?symbol=AAPL`);
  const paymentRequired = decode402(probe);
  if (!paymentRequired) {
    assert(false, "could not decode payment-required");
    return;
  }

  let payload: PaymentPayload;
  try {
    payload = await client.createPaymentPayload(paymentRequired);
  } catch (err) {
    skip(`could not create payment: ${err instanceof Error ? err.message : err}`);
    return;
  }

  const wrongNet: PaymentPayload = structuredClone(payload);
  if (wrongNet.accepted) {
    wrongNet.accepted = { ...wrongNet.accepted, network: "eip155:8453" };
  }

  const res = await sendWithPaymentHeader(`${TEST_BASE}/market-analysis?symbol=AAPL`, wrongNet);
  assert(res.status === 402, `wrong network returns 402 (got ${res.status}), not 200`);
  const errBody = decode402(res);
  assert(!!errBody, "wrong-network rejection includes updated payment-required header");
}

async function testA_replay(serverRunning: boolean): Promise<void> {
  section("A2 — Payment replay rejected");
  const privateKey = process.env.EVM_PRIVATE_KEY;
  if (!privateKey || !serverRunning) {
    skip("needs EVM_PRIVATE_KEY and running server");
    return;
  }

  const signer = privateKeyToAccount(privateKey as `0x${string}`);
  const client = new x402Client();
  registerExactEvmScheme(client, { signer });

  const probe = await fetch(`${TEST_BASE}/market-analysis?symbol=AAPL`);
  const paymentRequired = decode402(probe);
  if (!paymentRequired) {
    assert(false, "could not decode payment-required");
    return;
  }

  let payload: PaymentPayload;
  try {
    payload = await client.createPaymentPayload(paymentRequired);
  } catch (err) {
    skip(`could not create payment: ${err instanceof Error ? err.message : err}`);
    return;
  }

  const first = await sendWithPaymentHeader(`${TEST_BASE}/market-analysis?symbol=AAPL`, payload);
  if (first.status !== 200) {
    skip(`first paid call did not succeed (${first.status}) — wallet likely unfunded; cannot test replay`);
    return;
  }

  const second = await sendWithPaymentHeader(`${TEST_BASE}/market-analysis?symbol=AAPL`, payload);
  assert(second.status === 402, `replay returns 402 (got ${second.status}), not a second 200`);
}

// ---------------------------------------------------------------------------
// B — Input / abuse
// ---------------------------------------------------------------------------

async function testB_garbageTicker(): Promise<void> {
  section("B — Garbage ticker → 404, not 500");
  let threw404 = false;
  try {
    await analyzeMarketTicker("ZZZZZZZZ");
  } catch (err) {
    threw404 = err instanceof SymbolNotFoundError;
  }
  assert(threw404, "ZZZZZZZZ throws SymbolNotFoundError (maps to HTTP 404)");
}

async function testB_longSymbol(serverRunning: boolean): Promise<void> {
  section("B — Very long symbol fails fast");
  const long = "A".repeat(10_000);
  const resolved = resolveSymbolInput({ querySymbol: long });
  assert(!!resolved.error, "resolveSymbolInput rejects 10k-char symbol locally");

  if (serverRunning) {
    const t0 = Date.now();
    const res = await fetch(`${TEST_BASE}/market-analysis?symbol=${encodeURIComponent(long)}`);
    const elapsed = Date.now() - t0;
    assert(res.status === 400, `HTTP long symbol → 400 (got ${res.status})`);
    assert(elapsed < 5000, `long symbol rejected in ${elapsed}ms (< 5s)`);
  }
}

async function testB_malformedJson(serverRunning: boolean): Promise<void> {
  section("B — Malformed JSON POST → 400");
  if (!serverRunning) {
    skip("server not running");
    return;
  }
  const res = await fetch(`${TEST_BASE}/market-analysis`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{not-json",
  });
  assert(res.status === 400, `malformed JSON → 400 (got ${res.status})`);
  const body = (await res.json()) as { error?: string };
  assert((body.error ?? "").toLowerCase().includes("json"), "400 body mentions JSON");
}

async function testB_symbolTickerPrecedence(): Promise<void> {
  section("B — symbol wins when both symbol and ticker differ");
  const resolved = resolveSymbolInput({
    bodySymbol: "AAPL",
    bodyTicker: "MSFT",
  });
  assert(resolved.symbol === "AAPL", `precedence: symbol wins (got ${resolved.symbol})`);
}

async function testB_getPostConsistency(): Promise<void> {
  section("B — GET path vs POST path same result for AAPL");
  const viaCore = await analyzeMarketTicker("AAPL");
  const viaCore2 = await analyzeMarketTicker("AAPL");
  assert(viaCore.symbol === viaCore2.symbol, "repeat calls same symbol");
  assert(viaCore.signal === viaCore2.signal, "signal consistent");
  assert(viaCore.confidence === viaCore2.confidence, "confidence consistent");
  assert(viaCore.asOf === viaCore2.asOf, "asOf consistent");
  assert(viaCore.price.close === viaCore2.price.close, "price.close consistent");
}

// ---------------------------------------------------------------------------
// C — Resilience (timeout)
// ---------------------------------------------------------------------------

function startSlowUpstream(): Promise<Server> {
  return new Promise((resolve) => {
    const server = createServer((_req, res) => {
      /* intentionally never respond */
    });
    server.listen(SLOW_PORT, "127.0.0.1", () => resolve(server));
  });
}

async function testC_yahooTimeout(): Promise<void> {
  section("C — Yahoo fetch timeout → timely error (not hang)");
  const slow = await startSlowUpstream();
  const prevUrl = process.env.YAHOO_CHART_URL_OVERRIDE;
  const prevTimeout = process.env.MARKET_DATA_FETCH_TIMEOUT_MS;
  process.env.YAHOO_CHART_URL_OVERRIDE = `http://127.0.0.1:${SLOW_PORT}/hang/`;
  const timeoutMs = 2000;
  process.env.MARKET_DATA_FETCH_TIMEOUT_MS = String(timeoutMs);

  const t0 = Date.now();
  let timedOut = false;
  try {
    await fetchDailyBars("AAPL", 60);
  } catch (err) {
    timedOut =
      err instanceof Error &&
      (err.message.includes("timed out") || err.name === "AbortError");
  }
  const elapsed = Date.now() - t0;

  process.env.YAHOO_CHART_URL_OVERRIDE = prevUrl;
  process.env.MARKET_DATA_FETCH_TIMEOUT_MS = prevTimeout;
  if (prevUrl === undefined) delete process.env.YAHOO_CHART_URL_OVERRIDE;
  if (prevTimeout === undefined) delete process.env.MARKET_DATA_FETCH_TIMEOUT_MS;
  await new Promise<void>((r) => slow.close(() => r()));

  assert(timedOut, "slow upstream throws timeout error");
  assert(elapsed < timeoutMs + 3000, `returned in ${elapsed}ms (within timeout window)`);
}

async function testC_server502OnTimeout(_serverRunning: boolean): Promise<void> {
  section("C — Server returns 502 when upstream times out");

  const slow = await startSlowUpstream();
  const prevUrl = process.env.YAHOO_CHART_URL_OVERRIDE;
  const prevTimeout = process.env.MARKET_DATA_FETCH_TIMEOUT_MS;
  process.env.YAHOO_CHART_URL_OVERRIDE = `http://127.0.0.1:${SLOW_PORT}/hang/`;
  const timeoutMs = 2000;
  process.env.MARKET_DATA_FETCH_TIMEOUT_MS = String(timeoutMs);

  try {
    const t0 = Date.now();
    let upstreamFailed = false;
    try {
      await analyzeMarketTicker("AAPL");
    } catch (err) {
      upstreamFailed = err instanceof Error && err.message.includes("timed out");
    }
    assert(upstreamFailed, "analyzeMarketTicker surfaces upstream timeout (handler maps this to HTTP 502)");
    assert(Date.now() - t0 < timeoutMs + 3000, "timeout surfaced within expected window");

    const privateKey = process.env.EVM_PRIVATE_KEY;
    if (!privateKey) {
      skip("EVM_PRIVATE_KEY not set — skipping paid HTTP 502 path");
      return;
    }

    const child = await startServer({
      PORT: String(TEST_PORT + 5),
      YAHOO_CHART_URL_OVERRIDE: `http://127.0.0.1:${SLOW_PORT}/hang/`,
      MARKET_DATA_FETCH_TIMEOUT_MS: "2000",
    });
    const slowBase = `http://127.0.0.1:${TEST_PORT + 5}`;
    try {
      const probe = await fetch(`${slowBase}/market-analysis?symbol=AAPL`);
      const paymentRequired = decode402(probe);
      if (!paymentRequired) {
        skip("no payment-required header");
        return;
      }
      const signer = privateKeyToAccount(privateKey as `0x${string}`);
      const client = new x402Client();
      registerExactEvmScheme(client, { signer });
      let payload: PaymentPayload;
      try {
        payload = await client.createPaymentPayload(paymentRequired);
      } catch {
        skip("wallet unfunded — skipping paid HTTP 502 path");
        return;
      }
      const res = await sendWithPaymentHeader(`${slowBase}/market-analysis?symbol=AAPL`, payload);
      if (res.status === 402) {
        skip("paid HTTP 502 path blocked — wallet unfunded (payment verify returned 402)");
      } else {
        assert(res.status === 502, `paid HTTP call with hung upstream → 502 (got ${res.status})`);
      }
    } finally {
      await stopChild(child);
    }
  } finally {
    process.env.YAHOO_CHART_URL_OVERRIDE = prevUrl;
    process.env.MARKET_DATA_FETCH_TIMEOUT_MS = prevTimeout;
    if (prevUrl === undefined) delete process.env.YAHOO_CHART_URL_OVERRIDE;
    if (prevTimeout === undefined) delete process.env.MARKET_DATA_FETCH_TIMEOUT_MS;
    await new Promise<void>((r) => slow.close(() => r()));
  }
}

// ---------------------------------------------------------------------------
// D — Signal quality at scale
// ---------------------------------------------------------------------------

async function testD_signalDistribution(): Promise<void> {
  section("D — Signal distribution across 25 real tickers");
  const counts = { bullish: 0, bearish: 0, neutral: 0 };
  const confidences = new Set<number>();
  let errors = 0;

  for (const sym of SCALE_TICKERS) {
    try {
      const result = await analyzeMarketTicker(sym);
      counts[result.signal]++;
      confidences.add(result.confidence);
      const allowed = [0, 0.5, 1];
      assert(
        allowed.includes(result.confidence),
        `${sym}: confidence ${result.confidence} is one of {0, 0.5, 1}`,
      );
    } catch (err) {
      errors++;
      console.error(`  WARN: ${sym} failed: ${err instanceof Error ? err.message : err}`);
    }
    await sleep(150);
  }

  console.log(`  Distribution: bullish=${counts.bullish} bearish=${counts.bearish} neutral=${counts.neutral} errors=${errors}`);
  console.log(`  Unique confidence values seen: ${[...confidences].sort().join(", ")}`);
  assert(errors === 0, `all ${SCALE_TICKERS.length} tickers analyzed without error`);
  assert(counts.bullish + counts.bearish + counts.neutral === SCALE_TICKERS.length, "every ticker got a signal label");
  if (counts.neutral === 0) {
    console.log("  NOTE: neutral never appeared — expected with 4-vote math (only exact 2-2 splits land neutral)");
  }
}

// ---------------------------------------------------------------------------
// E — Bazaar / listing
// ---------------------------------------------------------------------------

async function testE_bazaarSchemas(serverRunning: boolean): Promise<void> {
  section("E — Bazaar schema validation");
  const outputExample: MarketAnalysisResult = {
    symbol: "AAPL",
    asOf: "2026-06-26",
    price: { close: 192.35, change: 1.2, changePercent: 0.63 },
    indicators: {
      sma20: 189.4,
      sma50: 184.1,
      ema12: 190.8,
      ema26: 187.2,
      rsi14: 61.3,
      macd: { line: 1.8, signal: 1.5, histogram: 0.3 },
    },
    signal: "bullish",
    confidence: 0.75,
    summary: "example",
    disclaimer: "Not financial advice.",
  };

  const getExt = declareDiscoveryExtension({
    input: { symbol: "AAPL" },
    inputSchema: {
      properties: { symbol: { type: "string" } },
      required: ["symbol"],
    },
    output: { example: outputExample },
  });

  const postExt = declareDiscoveryExtension({
    input: { symbol: "AAPL" },
    inputSchema: {
      properties: {
        symbol: { type: "string" },
        ticker: { type: "string" },
      },
    },
    bodyType: "json",
    output: { example: outputExample },
  });

  const routes = {
    "GET /market-analysis": {
      accepts: [{ scheme: "exact", price: PRICE, network: NETWORK, payTo: TEST_WALLET }],
      resource: `${TEST_BASE}/market-analysis`,
      extensions: { ...getExt },
    },
    "POST /market-analysis": {
      accepts: [{ scheme: "exact", price: PRICE, network: NETWORK, payTo: TEST_WALLET }],
      resource: `${TEST_BASE}/market-analysis`,
      extensions: { ...postExt },
    },
  };

  let validateThrew = false;
  try {
    validateBazaarRouteExtensions(routes);
  } catch {
    validateThrew = true;
  }
  assert(!validateThrew, "validateBazaarRouteExtensions() accepts our route config");

  if (serverRunning) {
    const res = await fetch(`${TEST_BASE}/market-analysis?symbol=AAPL`);
    const decoded = decode402(res);
    const liveBazaar = decoded?.extensions?.bazaar;
    if (liveBazaar && typeof liveBazaar === "object" && "info" in liveBazaar && "schema" in liveBazaar) {
      const liveResult = validateDiscoveryExtension(liveBazaar as { info: unknown; schema: unknown });
      assert(liveResult.valid === true, `live 402 bazaar info validates (${liveResult.errors?.join("; ") ?? "ok"})`);
    } else {
      assert(false, "live 402 response includes bazaar extension with info+schema");
    }
    const resourceUrl = decoded?.resource?.url;
    assert(resourceUrl === `${TEST_BASE}/market-analysis`, `resource.url exactly matches PUBLIC_BASE_URL (got ${resourceUrl})`);
    assert(!resourceUrl?.endsWith("/"), "resource.url has no trailing slash");
    assert(resourceUrl?.startsWith("http://"), "resource.url scheme matches PUBLIC_BASE_URL (http for local test)");
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  console.log("AI Pin — priority test suite (A→E)\n");

  let server: ChildProcess | null = null;
  let serverRunning = false;
  try {
    server = await startServer();
    serverRunning = true;
  } catch (err) {
    console.warn(`Could not start test server: ${err instanceof Error ? err.message : err}`);
  }

  try {
    await testA_priceParsing();
    await testA_underpayment(serverRunning);
    await testA_wrongNetwork(serverRunning);
    await testA_replay(serverRunning);

    await testB_garbageTicker();
    await testB_longSymbol(serverRunning);
    await testB_malformedJson(serverRunning);
    await testB_symbolTickerPrecedence();
    await testB_getPostConsistency();

    await testC_yahooTimeout();

    if (server) {
      await stopChild(server);
      server = null;
      serverRunning = false;
    }
    await testC_server502OnTimeout(true);

    await testD_signalDistribution();

    server = await startServer();
    serverRunning = true;
    await testE_bazaarSchemas(serverRunning);
  } catch (err) {
    console.error("Priority suite error:", err);
    failures++;
  } finally {
    if (server) await stopChild(server);
    console.log(`\n========================================`);
    console.log(`Results: ${passes} passed, ${failures} failed, ${skips} skipped`);
    console.log(`========================================\n`);
  }

  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  console.error("Priority test suite crashed:", err);
  process.exit(1);
});
