/**
 * Buyer-side test client — pays for and calls your own running server.
 * Supports GET (?symbol=) and POST ({"symbol":"..."}) routes.
 *
 * Usage:
 *   npm run test:client -- AAPL
 *   npm run test:client -- AAPL post
 */
import "dotenv/config";
import { wrapFetchWithPayment } from "@x402/fetch";
import { x402Client } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const BASE_URL = process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 3000}`;
const symbol = process.argv[2] || "AAPL";
const method = (process.argv[3] || "get").toLowerCase();

async function main() {
  const privateKey = process.env.EVM_PRIVATE_KEY;
  if (!privateKey) {
    console.error(
      "Missing EVM_PRIVATE_KEY in your environment. Add a Base Sepolia test wallet's private key to .env to run this client.",
    );
    process.exit(1);
  }

  const signer = privateKeyToAccount(privateKey as `0x${string}`);
  console.log(`Buyer wallet: ${signer.address}`);

  const client = new x402Client();
  registerExactEvmScheme(client, { signer });
  const fetchWithPayment = wrapFetchWithPayment(fetch, client);

  let response: Response;
  if (method === "post") {
    const url = `${BASE_URL}/market-analysis`;
    console.log(`Requesting POST (will auto-pay if a 402 comes back): ${url}`);
    response = await fetchWithPayment(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbol }),
    });
  } else {
    const url = `${BASE_URL}/market-analysis?symbol=${encodeURIComponent(symbol)}`;
    console.log(`Requesting GET (will auto-pay if a 402 comes back): ${url}`);
    response = await fetchWithPayment(url, { method: "GET" });
  }

  if (!response.ok) {
    console.error(`Request failed: HTTP ${response.status}`);
    const text = await response.text();
    console.error(text || "(empty body)");
    if (response.status === 402) {
      console.error(
        "\nPayment did not complete. Fund this wallet with Base Sepolia testnet USDC:\n" +
          "  https://faucet.circle.com  (select Base Sepolia, paste the buyer address above)\n" +
          "Then re-run this script.",
      );
    }
    process.exit(1);
  }

  const data = await response.json();
  console.log("\nPaid response:\n", JSON.stringify(data, null, 2));
}

main().catch((err) => {
  console.error("Test client error:", err);
  process.exit(1);
});
