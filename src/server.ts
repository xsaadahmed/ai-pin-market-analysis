/**
 * AI Pin — Market/Trading Analysis x402 endpoint.
 *
 * GET  /market-analysis?symbol=AAPL
 * POST /market-analysis  { "symbol": "AAPL" }  (or "ticker")
 *   -> { symbol, asOf, price, indicators, signal, confidence, summary, disclaimer }
 *
 * Paid via x402 (HTTP 402 Payment Required). Bazaar discovery metadata follows
 * the pattern in x402-foundation/x402/examples/typescript/servers/bazaar.
 */
import "dotenv/config";
import express, { type Request, type Response, type NextFunction } from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";

import {
  analyzeMarketTicker,
  InsufficientHistoryError,
  SymbolNotFoundError,
} from "./analyzeMarketTicker.js";
import { buildAiSummarizer } from "./aiSummary.js";
import { resolveSymbolInput } from "./symbolInput.js";

type RoutesConfig = Parameters<typeof paymentMiddleware>[0];
type NetworkId = Parameters<InstanceType<typeof x402ResourceServer>["register"]>[0];

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const PORT = Number(process.env.PORT || 3000);
const EVM_ADDRESS = process.env.WALLET_ADDRESS;
const NETWORK = (process.env.NETWORK || "eip155:84532") as NetworkId;
const FACILITATOR_URL = process.env.FACILITATOR_URL || "https://x402.org/facilitator";
const PRICE = process.env.PRICE || "$0.08";
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`;

if (!EVM_ADDRESS) {
  console.error(
    "Missing WALLET_ADDRESS in your environment. Copy .env.example to .env and set your receiving wallet address before starting the server.",
  );
  process.exit(1);
}

const summarize = buildAiSummarizer(process.env.ANTHROPIC_API_KEY);
if (summarize) {
  console.log(`AI-generated summaries enabled (model: ${process.env.ANTHROPIC_MODEL || "claude-haiku-4-5-20251001"})`);
} else {
  console.log("AI-generated summaries disabled (no ANTHROPIC_API_KEY set) — using deterministic template summaries.");
}

const SERVICE_NAME = "AI Pin — Market Analysis";
const SERVICE_TAGS = ["finance", "trading", "market-analysis", "technical-indicators", "ai-pin"];
const SERVICE_ICON = "https://ai-pin.io/favicon.ico";
const ROUTE_DESCRIPTION =
  "AI-grounded technical market analysis for a stock ticker: moving averages, RSI, MACD, a composite bullish/bearish/neutral signal, and a plain-English summary.";

const paymentAccepts = [
  {
    scheme: "exact" as const,
    price: PRICE,
    network: NETWORK,
    payTo: EVM_ADDRESS,
  },
];

const outputExample = {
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
  summary:
    "AAPL is up 0.63% on the latest session. The overall technical picture leans bullish based on price above key moving averages and positive momentum.",
  disclaimer: "Automated technical analysis generated from historical price data. Not financial advice.",
};

const symbolInputSchema = {
  properties: {
    symbol: {
      type: "string",
      description: 'Ticker symbol, e.g. "AAPL". US equities resolve by default; pass an explicit suffix (e.g. "7203.T") for other markets.',
    },
  },
  required: ["symbol"],
};

const symbolBodyInputSchema = {
  properties: {
    symbol: {
      type: "string",
      description: 'Ticker symbol, e.g. "AAPL".',
    },
    ticker: {
      type: "string",
      description: 'Alias for symbol, e.g. "AAPL".',
    },
  },
};

// ---------------------------------------------------------------------------
// x402 setup
// ---------------------------------------------------------------------------

const facilitatorClient = new HTTPFacilitatorClient({ url: FACILITATOR_URL });
const resourceServer = new x402ResourceServer(facilitatorClient).register(NETWORK, new ExactEvmScheme());

const routes: RoutesConfig = {
  "GET /market-analysis": {
    accepts: paymentAccepts,
    description: ROUTE_DESCRIPTION,
    mimeType: "application/json",
    resource: `${PUBLIC_BASE_URL}/market-analysis`,
    serviceName: SERVICE_NAME,
    tags: SERVICE_TAGS,
    iconUrl: SERVICE_ICON,
    extensions: {
      ...declareDiscoveryExtension({
        input: { symbol: "AAPL" },
        inputSchema: symbolInputSchema,
        output: { example: outputExample },
      }),
    },
  },
  "POST /market-analysis": {
    accepts: paymentAccepts,
    description: ROUTE_DESCRIPTION,
    mimeType: "application/json",
    resource: `${PUBLIC_BASE_URL}/market-analysis`,
    serviceName: SERVICE_NAME,
    tags: SERVICE_TAGS,
    iconUrl: SERVICE_ICON,
    extensions: {
      ...declareDiscoveryExtension({
        input: { symbol: "AAPL" },
        inputSchema: symbolBodyInputSchema,
        bodyType: "json",
        output: { example: outputExample },
      }),
    },
  },
};

// ---------------------------------------------------------------------------
// Shared handler
// ---------------------------------------------------------------------------

function extractSymbol(req: Request): ReturnType<typeof resolveSymbolInput> {
  const body = req.body as { symbol?: unknown; ticker?: unknown } | undefined;
  return resolveSymbolInput({
    querySymbol: req.query.symbol,
    bodySymbol: body?.symbol,
    bodyTicker: body?.ticker,
  });
}

async function handleMarketAnalysis(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const resolved = extractSymbol(req);
    if (resolved.error) {
      res.status(400).json({ error: resolved.error });
      return;
    }
    if (!resolved.symbol) {
      res.status(400).json({
        error: 'Missing required "symbol" (or "ticker") to analyze. Use GET ?symbol=AAPL or POST {"symbol":"AAPL"}.',
      });
      return;
    }

    const result = await analyzeMarketTicker(resolved.symbol, { summarize });
    res.json(result);
  } catch (err) {
    if (err instanceof SymbolNotFoundError) {
      res.status(404).json({ error: err.message });
      return;
    }
    if (err instanceof InsufficientHistoryError) {
      res.status(422).json({ error: err.message });
      return;
    }
    next(err);
  }
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

const app = express();
app.use(express.json());
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof SyntaxError && "body" in err) {
    res.status(400).json({ error: "Invalid JSON body" });
    return;
  }
  next(err);
});

app.get("/", (_req, res) => {
  res.json({
    service: "AI Pin Market Analysis",
    routes: [
      "GET /market-analysis?symbol=TICKER",
      'POST /market-analysis {"symbol":"TICKER"}',
    ],
    price: PRICE,
    network: NETWORK,
    status: "ok",
  });
});

// Validate required params before payment middleware — malformed requests
// should fail with 400, not 402.
app.get("/market-analysis", (req: Request, res: Response, next: NextFunction) => {
  const resolved = extractSymbol(req);
  if (resolved.error) {
    res.status(400).json({ error: resolved.error });
    return;
  }
  if (!resolved.symbol) {
    res.status(400).json({ error: 'Missing required query parameter "symbol", e.g. /market-analysis?symbol=AAPL' });
    return;
  }
  next();
});

app.post("/market-analysis", (req: Request, res: Response, next: NextFunction) => {
  const resolved = extractSymbol(req);
  if (resolved.error) {
    res.status(400).json({ error: resolved.error });
    return;
  }
  if (!resolved.symbol) {
    res.status(400).json({
      error: 'Missing required JSON body field "symbol" or "ticker", e.g. {"symbol":"AAPL"}',
    });
    return;
  }
  next();
});

app.use(paymentMiddleware(routes, resourceServer));

app.get("/market-analysis", handleMarketAnalysis);
app.post("/market-analysis", handleMarketAnalysis);

app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (err instanceof SyntaxError && "body" in err) {
    res.status(400).json({ error: "Invalid JSON body" });
    return;
  }
  if (res.headersSent) {
    next(err);
    return;
  }
  console.error("Unhandled error in /market-analysis:", err);
  res.status(502).json({ error: "Upstream market data provider error. Try again shortly." });
});

app.listen(PORT, () => {
  console.log(`AI Pin Market Analysis listening on http://localhost:${PORT}`);
  console.log(`Try:  curl "http://localhost:${PORT}/market-analysis?symbol=AAPL"`);
  console.log(`      curl -X POST "http://localhost:${PORT}/market-analysis" -H "Content-Type: application/json" -d '{"symbol":"AAPL"}'`);
  console.log(`(Those curls will get back HTTP 402 until a payment header is attached — see scripts/test-client.ts)`);
});
