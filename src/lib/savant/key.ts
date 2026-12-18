/**
 * Bring-your-own-key transport. The author's SubQ key lives in their browser
 * (localStorage) and travels in this header on each agent request. The server
 * hands it to SubQ and keeps it only in memory: it is never written to the
 * database, the ledger or a log.
 *
 * No Node imports here: both the browser and the route handlers use this file.
 */

export const SAVANT_KEY_HEADER = "x-subq-key";

/** Optional keys of services that help with sources. Same transport, same rule: never stored. */
export const FIRECRAWL_KEY_HEADER = "x-firecrawl-key";
export const SCITE_KEY_HEADER = "x-scite-key";
/** "paid" when the author's Scite plan includes the paid API; without it only the public data is used. */
export const SCITE_PLAN_HEADER = "x-scite-plan";

export interface ServiceKeys {
  firecrawl?: string;
  scite?: string;
  /** The Scite key belongs to a plan with the paid API (search of citation statements, related papers). */
  scitePaid?: boolean;
}

export function serviceKeysFromRequest(request: Request): ServiceKeys {
  return {
    firecrawl: request.headers.get(FIRECRAWL_KEY_HEADER)?.trim() || undefined,
    scite: request.headers.get(SCITE_KEY_HEADER)?.trim() || undefined,
    scitePaid: request.headers.get(SCITE_PLAN_HEADER)?.trim().toLowerCase() === "paid",
  };
}

export function keyFromRequest(request: Request): string | undefined {
  return request.headers.get(SAVANT_KEY_HEADER)?.trim() || undefined;
}

/** Thrown when neither the request nor the server environment has a key. */
export class SavantKeyError extends Error {
  readonly status = 401;
  constructor() {
    super("No SubQ API key. Add your key with the key button in the agent panel.");
    this.name = "SavantKeyError";
  }
}

/** True for a missing key and for a key SubQ answered with 401 `invalid_api_key`. */
export function isKeyError(error: unknown): boolean {
  return (error as { status?: number } | null)?.status === 401;
}

export function describeError(error: unknown): string {
  if (error instanceof SavantKeyError) return error.message;
  if (isKeyError(error)) return "SubQ rejected the API key. Check it with the key button in the agent panel.";
  return error instanceof Error ? error.message : String(error);
}

/** Body and status for a failed agent request; 401 tells the browser to ask for a key. */
export function errorResponse(error: unknown, fallbackStatus = 502): Response {
  return Response.json({ error: describeError(error) }, { status: isKeyError(error) ? 401 : fallbackStatus });
}
