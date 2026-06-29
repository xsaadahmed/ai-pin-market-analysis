# AI Pin — Market/Trading Analysis (x402)

A paid API endpoint for [AI Pin](https://ai-pin.io) that returns technical
market analysis for a stock ticker — moving averages, RSI, MACD, a
composite bullish/bearish/neutral signal, and a plain-English summary —
gated behind an [x402](https://x402.org) payment instead of an API key,
so it's discoverable and callable by agents on the
[x402 Bazaar](https://docs.x402.org/extensions/bazaar) / `agentic.market`.

Modeled on the same shape as the
[x402 bazaar example](https://github.com/x402-foundation/x402/tree/main/examples/typescript/servers/bazaar),
scoped to one endpoint.

```
GET /market-analysis?symbol=AAPL
```

```json
{
  "symbol": "AAPL",
  "asOf": "2026-06-26",
  "price": { "close": 192.35, "change": 1.2, "changePercent": 0.63 },
  "indicators": {
    "sma20": 189.4, "sma50": 184.1, "ema12": 190.8, "ema26": 187.2,
    "rsi14": 61.3,
    "macd": { "line": 1.8, "signal": 1.5, "histogram": 0.3 }
  },
  "signal": "bullish",
  "confidence": 0.75,
  "summary": "AAPL is up 0.63% on the latest session. The overall technical picture leans bullish...",
  "disclaimer": "Automated technical analysis generated from historical price data. Not financial advice."
}
```

## How it's built

| File | What it does |
|---|---|
| `src/indicators.ts` | Pure SMA/EMA/RSI/MACD math, no I/O |
| `src/marketData.ts` | Fetches + parses free daily OHLC data from [Stooq](https://stooq.com) (no API key needed) |
| `src/analysis.ts` | Turns price history into a composite signal + confidence + summary |
| `src/aiSummary.ts` | Optional: upgrades the summary to AI-written commentary (Claude), grounded strictly in the already-computed numbers |
| `src/server.ts` | Express server, x402 payment middleware, Bazaar discovery metadata |
| `scripts/test-*.ts` | Standalone, no-network sanity checks for the math/logic |
| `scripts/test-client.ts` | Buyer-side client that pays for and calls your own running server (testnet) |

**Why Stooq for data:** free, no API key, no per-call cost to pass through —
keeps unit economics simple at $0.05–0.10/call. Swap it for a paid provider
later without touching `indicators.ts` or `analysis.ts`.

**Why the AI summary is optional and grounded:** the indicators and signal
are computed deterministically first; the LLM (if enabled) is only ever
asked to narrate numbers it's given, never to generate its own — so a model
hiccup can never change what a paying caller actually gets charged for.

## Quickstart

```bash
npm install
cp .env.example .env
# edit .env: set WALLET_ADDRESS to your EVM receiving address
npm run dev
```

This starts the server on `http://localhost:3000`, on **Base Sepolia
testnet** by default (no real money). Hitting the endpoint with a plain
`curl` will correctly get back `HTTP 402 Payment Required` — that's the
protocol working, not a bug:

```bash
curl "http://localhost:3000/market-analysis?symbol=AAPL"
```

### Verify the analysis logic itself (no payment, no network)

```bash
npm test
```

Runs all three logic sanity checks (`indicators`, `market-data` parsing,
end-to-end `analysis`) against synthetic data. These were run and passing
as of when this was built — see "What's been tested" below.

### Pay for and call your own endpoint (testnet, end-to-end)

1. Get a Base Sepolia test wallet and fund it with testnet USDC at the
   [Circle faucet](https://faucet.circle.com) (select Base Sepolia).
2. Add that wallet's private key to `.env` as `EVM_PRIVATE_KEY`.
3. With `npm run dev` running in one terminal:
   ```bash
   npm run test:client -- AAPL
   ```
   This pays the `$0.08` (testnet) price and prints the paid response.

## Going to mainnet

1. In `.env`, set `NETWORK=eip155:8453` (Base mainnet) and point
   `FACILITATOR_URL` at a mainnet-capable facilitator — the Coinbase
   Developer Platform (CDP) facilitator is the standard choice; see
   ["Running on Mainnet"](https://docs.x402.org) in the x402 docs for the
   exact current setup steps (this changes more often than the testnet
   flow, so it's worth checking fresh).
2. Set `WALLET_ADDRESS` to a real wallet you control.
3. Deploy `src/server.ts` somewhere with a stable public URL (Railway,
   Render, Fly.io, a VPS, etc.) and set `PUBLIC_BASE_URL` to that URL —
   this is what gets advertised in the Bazaar discovery metadata.

## Getting listed on the Bazaar / agentic.market

The route config in `src/server.ts` already sets `extensions.bazaar.discoverable: true`
plus `inputSchema`/`outputSchema`, which is what lets a Bazaar-aware
facilitator/crawler (and by extension `agentic.market`) surface your
endpoint automatically — there's typically no separate manual submission
step once your server is live on mainnet with the facilitator. Once
deployed, confirm it's indexed by checking the Bazaar discovery endpoint
or the `agentic.market` listing page for your service name
("AI Pin — Market Analysis").

## What's been tested vs. what hasn't (read this before you ship)

I built this without network access, so the first draft was verified two
ways: (1) full unit tests of the actual logic against synthetic data, and
(2) a real `npm install` + live run done separately, which caught issues
I couldn't have caught myself. Here's the honest state after both rounds:

**Fixed based on real `npm install`/runtime results:**
- `npm run build` had 3 TypeScript errors (Anthropic response typed as `{}`,
  `NETWORK` not matching the SDK's expected network-ID type, and the
  `routes` config's `as const` conflicting with the SDK's `RoutesConfig`
  type). Fixed by typing values directly off the actual SDK functions
  (`Parameters<typeof paymentMiddleware>[0]`, etc.) instead of guessing type
  names — this stays correct even if the SDK's exported type names change.
- **Stooq blocked server-side requests** with bot verification — the
  "free, no API key" data source the first draft relied on stopped working
  for non-browser requests. Switched the default provider to **Yahoo
  Finance's chart API** (also free, no key, JSON instead of CSV), with
  Stooq kept as an opt-in alternate (`MARKET_DATA_PROVIDER=stooq` +
  `STOOQ_API_KEY`) for anyone who already has a key. Re-verified the
  indicator/analysis pipeline against the new parser — all green.
- **Bazaar discovery metadata was malformed** — the v2 SDK wants
  `declareDiscoveryExtension({ info, schema })` from `@x402/extensions`,
  not a hand-rolled `{ discoverable, inputSchema, outputSchema }` object.
  Switched to the helper. *Not yet independently confirmed* — I don't have
  the package installed to check `declareDiscoveryExtension`'s exact
  parameter names, so if `npm run build` still complains about this call,
  paste the error and I'll adjust the field names precisely.
- **A request missing `?symbol=` returned 402 instead of 400** — the
  payment middleware was intercepting before validation ran. Fixed by
  registering a tiny validation handler for the same route *before*
  `paymentMiddleware`, so Express runs it first and a malformed request
  never gets charged for.

**Still open / needs your verification:**
- End-to-end paid call (`npm run test:client`) — needs a Base Sepolia
  wallet funded via the [Circle faucet](https://faucet.circle.com) and its
  private key in `.env` as `EVM_PRIVATE_KEY`. Not run yet.
- The `declareDiscoveryExtension` field names above, per the note.
- Mainnet facilitator setup, once testnet is fully green.

Recommend re-running `npm run build && npm test`, then the testnet
payment flow, and sharing any new errors — that loop is working well.

Recommend running through the Quickstart above yourself end-to-end on
testnet before pointing real money at this.

## Extending this

- **More tickers/asset classes:** Stooq covers most major equity markets
  and some indices/commodities via suffix (`.us`, `.uk`, `.jp`, ...); crypto
  and forex would need a different `marketData.ts` provider.
- **More AI Pin endpoints on the same server:** add another key to the
  `routes` object in `server.ts` (e.g. `"GET /sentiment"` for the
  Community Engagement & Sentiment Analysis service discussed earlier) —
  the payment middleware handles multiple routes out of the box.
- **Bittensor integration:** if AI Pin's existing Bittensor subnet work
  produces a sentiment or signal feed, that's a natural drop-in replacement
  for (or addition to) `aiSummary.ts`'s narration step.
