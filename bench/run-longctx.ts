/**
 * Condition A: the whole frozen ledger in ONE Savant request, with the
 * Reviewer agent exactly as the app runs it.
 *
 *   npx tsx --env-file=.env.local bench/run-longctx.ts --run 1
 *
 * Stop criterion of the plan: three runs, no more. A run file is never
 * overwritten.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runReview } from "../src/lib/agents/reviewer";
import { newCalibration } from "../src/lib/ledger/budget";
import { SAVANT_MODEL } from "../src/lib/savant/client";
import { RESULTS_DIR, arg, loadFrozenLedger, logAttempt } from "./lib";

const MAX_TOKENS = 90_000;
const WINDOW = 4_000_000;

const run = Number(arg("run", "0"));
if (![1, 2, 3].includes(run)) throw new Error("Pass --run 1, 2 or 3.");
const outPath = join(RESULTS_DIR, `longctx-run${run}.json`);
if (existsSync(outPath)) throw new Error(`${outPath} exists. Runs are not repeated.`);

async function main(): Promise<void> {
  const { frozen, ledger } = loadFrozenLedger();
  console.log(`long context run ${run}: ${ledger.sources.length} sources, ${frozen.chars.total} chars ...`);
  const estimate = Math.round(frozen.chars.total / frozen.charsPerToken);
  if (estimate + MAX_TOKENS > WINDOW) throw new Error(`About ${estimate} input tokens plus ${MAX_TOKENS} output does not fit the window.`);
  const startedAt = new Date().toISOString();
  // A request that fails leaves no run file and may be started again; the attempt log keeps the trace.
  logAttempt({ run: `longctx-run${run}`, event: "start", frozenSha256: frozen.serializedSha256, model: SAVANT_MODEL });
  const result = await runReview(ledger, {
    calibration: newCalibration(frozen.charsPerToken),
    effort: "high",
    maxTokens: MAX_TOKENS,
    cacheKey: "bench-longctx",
    metadata: { purpose: "bench-longctx", run: String(run) },
  }).catch((error: Error) => {
    logAttempt({ run: `longctx-run${run}`, event: "failed", error: error.message });
    throw error;
  });
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        condition: "longctx",
        model: SAVANT_MODEL,
        effort: "high",
        run,
        startedAt,
        frozenSha256: frozen.serializedSha256,
        requests: 1,
        usage: result.usage,
        latencySeconds: Math.round(result.latencyMs / 100) / 10,
        rawCount: result.rawCount,
        groundingRate: result.groundingRate,
        findings: result.findings,
        rejected: result.rejected,
      },
      null,
      1,
    ) + "\n",
  );
  logAttempt({ run: `longctx-run${run}`, event: "end", promptTokens: result.usage?.promptTokens, grounded: result.findings.length });
  console.log(
    `prompt=${result.usage?.promptTokens} cached=${result.usage?.cachedTokens} out=${result.usage?.completionTokens} ` +
      `${Math.round(result.latencyMs / 1000)}s raw=${result.rawCount} grounded=${result.findings.length} -> ${outPath}`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
