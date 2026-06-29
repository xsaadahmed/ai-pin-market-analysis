/** Max ticker length — rejects abuse payloads before any paid or upstream work. */
export const MAX_SYMBOL_LENGTH = 64;

export interface ResolvedSymbol {
  symbol: string | null;
  /** When set, respond with HTTP 400 and this message. */
  error?: string;
}

/**
 * Resolves the ticker from query/body fields.
 * Precedence: query `symbol` > body `symbol` > body `ticker`.
 */
export function resolveSymbolInput(input: {
  querySymbol?: unknown;
  bodySymbol?: unknown;
  bodyTicker?: unknown;
}): ResolvedSymbol {
  if (typeof input.querySymbol === "string" && input.querySymbol.trim()) {
    return validateSymbol(input.querySymbol.trim());
  }
  if (typeof input.bodySymbol === "string" && input.bodySymbol.trim()) {
    return validateSymbol(input.bodySymbol.trim());
  }
  if (typeof input.bodyTicker === "string" && input.bodyTicker.trim()) {
    return validateSymbol(input.bodyTicker.trim());
  }
  return { symbol: null };
}

function validateSymbol(symbol: string): ResolvedSymbol {
  if (symbol.length > MAX_SYMBOL_LENGTH) {
    return {
      symbol: null,
      error: `Symbol exceeds maximum length of ${MAX_SYMBOL_LENGTH} characters.`,
    };
  }
  return { symbol };
}
