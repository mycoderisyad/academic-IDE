/**
 * Score every finished run against the planted ground truth and decide the
 * pre-registered hypothesis.
 *
 *   npx tsx bench/score.ts
 *
 * H: mean recall of the long-context condition is at least 20 percentage
 * points above the per-claim RAG baseline with the same generator (Savant).
 * H is rejected if the difference is below 20 pp OR long-context recall is
 * below 70%. Three runs per condition. The RAG baseline with another
 * generator is reported as exploratory and does not enter the verdict.
 *
 * The verdict is the point estimate the plan asks for. The three runs of a
 * condition are repeated samples of the same 40 plants, not 120 independent
 * observations, so the interval reported next to it resamples the plants
 * (paired bootstrap).
 */
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Finding } from "../src/lib/agents/reviewer";
import type { RawFinding } from "../src/lib/agents/schemas";
import { findQuote } from "../src/lib/ledger/quotes";
import { normalizeText } from "../src/lib/ledger/serialize";
import { Matcher, PLANT_TYPES, RESULTS_DIR, TRUTH_PATH, loadFrozenLedger, mulberry32, readJson, type Plant, type PlantType, type Side, type Truth } from "./lib";

interface Span {
  ref: string;
  start: number;
  end: number;
}

export interface RunFile {
  condition: string;
  model: string;
  run: number;
  frozenSha256: string;
  requests: number;
  failedRequests?: number;
  failedClaims?: Span[];
  usage: { promptTokens: number; cachedTokens?: number; completionTokens: number } | null;
  latencySeconds: number;
  rawCount: number;
  groundingRate: number;
  findings: Finding[];
  rejected?: { raw: RawFinding; reason: string }[];
}

/**
 * Exploratory, added after the long-context runs were seen: a finding whose
 * quote is not in the block it names is discarded by the app, and so by the
 * verdict. Many of those quotes are verbatim but carry the id of a
 * neighbouring block. Here each such quote is looked up in the block it names
 * and, failing that, in every history turn and draft chapter. The same rule
 * is applied to every condition; it does not enter the verdict.
 */
export function relocate(run: RunFile, texts: Map<string, string>): { a: Side; b: Side }[] {
  const session = [...texts.entries()].filter(([ref]) => !ref.startsWith("s"));
  const place = (claim: RawFinding["claim_a"] | undefined): Side | null => {
    if (!claim?.quote) return null;
    const named = texts.get(claim.ref);
    const direct = named === undefined ? null : findQuote(named, claim.quote);
    if (direct) return { ref: claim.ref, ...direct, quote: claim.quote };
    for (const [ref, text] of session) {
      const match = findQuote(text, claim.quote);
      if (match) return { ref, ...match, quote: claim.quote };
    }
    return null;
  };
  const out: { a: Side; b: Side }[] = [];
  for (const { raw } of run.rejected ?? []) {
    const a = place(raw.claim_a);
    const b = place(raw.claim_b);
    if (a && b && !(a.ref === b.ref && a.start === b.start)) out.push({ a, b });
  }
  return out;
}

export interface RunScore {
  file: string;
  condition: string;
  model: string;
  run: number;
  /** Plants found by a grounded finding. */
  detected: string[];
  /** Exploratory: plants found only by a discarded finding whose quotes exist verbatim under another block id. */
  detectedAfterRelocation: string[];
  /** Plants on a claim whose request failed: not found, but counted as found in the verdict (worst case for H). */
  unanswered: string[];
  recallByType: Record<PlantType, number>;
  /** Controls (consistent pairs) reported as contradictions: false alarms. */
  controlsFlagged: string[];
  /** Grounded findings that hit neither a plant nor a control: real inconsistencies of the corpus or false alarms. Not judged here. */
  otherFindings: number;
  rawCount: number;
  groundingRate: number;
  requests: number;
  failedRequests: number;
  promptTokens: number;
  latencySeconds: number;
}

const touches = (span: Span, plant: Plant) => [plant.a, plant.b].some((s) => s.ref === span.ref && s.start < span.end && span.start < s.end);

export function scoreRun(file: string, run: RunFile, truth: Pick<Truth, "plants" | "controls">, matcher: Matcher, texts = new Map<string, string>()): RunScore {
  const relocated = relocate(run, texts);
  const found = (p: Plant) => run.findings.some((f) => matcher.matches(f, p));
  const detected = truth.plants.filter(found).map((p) => p.id);
  const hits = new Set(detected);
  const unanswered = truth.plants.filter((p) => !hits.has(p.id) && (run.failedClaims ?? []).some((c) => touches(c, p))).map((p) => p.id);
  const recallByType = Object.fromEntries(
    PLANT_TYPES.map((type) => {
      const of = truth.plants.filter((p) => p.type === type);
      return [type, of.length ? of.filter((p) => hits.has(p.id)).length / of.length : 0];
    }),
  ) as Record<PlantType, number>;
  const marked = [...truth.plants, ...truth.controls];
  return {
    file,
    condition: run.condition,
    model: run.model,
    run: run.run,
    detected,
    detectedAfterRelocation: truth.plants.filter((p) => !hits.has(p.id) && relocated.some((f) => matcher.matches(f, p))).map((p) => p.id),
    unanswered,
    recallByType,
    controlsFlagged: truth.controls.filter(found).map((p) => p.id),
    otherFindings: run.findings.filter((f) => !marked.some((p) => matcher.matches(f, p))).length,
    rawCount: run.rawCount,
    groundingRate: run.groundingRate,
    requests: run.requests,
    failedRequests: run.failedRequests ?? 0,
    promptTokens: run.usage?.promptTokens ?? 0,
    latencySeconds: run.latencySeconds,
  };
}

const sum = (values: number[]) => values.reduce((a, v) => a + v, 0);
const mean = (values: number[]) => (values.length ? sum(values) / values.length : 0);

/**
 * The pre-registered decision, on whole counts so that a result exactly on a
 * threshold is not lost to floating point. `longctx` and `rag` are the
 * numbers of plants detected in each of the three runs.
 */
export function verdict(longctx: number[], rag: number[], plants: number): { status: "confirmed" | "refuted" | "incomplete"; reason: string } {
  if (longctx.length !== 3 || rag.length !== 3 || plants === 0) {
    return { status: "incomplete", reason: `needs 3 + 3 runs, has ${longctx.length} long-context and ${rag.length} RAG (Savant)` };
  }
  const trials = 3 * plants;
  const a = sum(longctx);
  const b = sum(rag);
  const enoughDifference = (a - b) * 100 >= 20 * trials;
  const enoughRecall = a * 100 >= 70 * trials;
  const reason =
    `difference ${(((a - b) / trials) * 100).toFixed(1)} pp ${enoughDifference ? ">=" : "<"} 20, ` +
    `long-context recall ${((a / trials) * 100).toFixed(1)}% ${enoughRecall ? ">=" : "<"} 70`;
  return { status: enoughDifference && enoughRecall ? "confirmed" : "refuted", reason };
}

/**
 * 95% interval by resampling the plants. `a` and `b` hold, per plant, the
 * fraction of runs that detected it in the two conditions.
 */
export function bootstrap(a: number[], b: number[], rounds = 10_000, seed = 20261216): { recallA: [number, number]; difference: [number, number] } {
  const random = mulberry32(seed);
  const n = a.length;
  const recalls: number[] = [];
  const differences: number[] = [];
  for (let r = 0; r < rounds; r++) {
    let sa = 0;
    let sb = 0;
    for (let i = 0; i < n; i++) {
      const pick = Math.floor(random() * n);
      sa += a[pick];
      sb += b[pick];
    }
    recalls.push(sa / n);
    differences.push((sa - sb) / n);
  }
  const interval = (values: number[]): [number, number] => {
    const sorted = [...values].sort((x, y) => x - y);
    return [sorted[Math.floor(0.025 * rounds)], sorted[Math.min(rounds - 1, Math.floor(0.975 * rounds))]];
  };
  return { recallA: interval(recalls), difference: interval(differences) };
}

function main(): void {
  const truth = readJson<Truth>(TRUTH_PATH);
  const { frozen, ledger } = loadFrozenLedger();
  if (frozen.serializedSha256 !== truth.frozenSha256) throw new Error("Ground truth and frozen corpus do not belong together.");
  const matcher = new Matcher(frozen);
  const texts = new Map<string, string>([
    ...ledger.sources.map((s) => [s.sid, normalizeText(s.text)] as [string, string]),
    ...ledger.documents.map((d) => [d.did, normalizeText(d.text)] as [string, string]),
    ...ledger.events.map((e) => [`e${e.seq}`, normalizeText(e.content)] as [string, string]),
  ]);
  const files = existsSync(RESULTS_DIR) ? readdirSync(RESULTS_DIR).filter((f) => /^(longctx|rag-[a-z]+)-run[123]\.json$/.test(f)).sort() : [];
  const scores: RunScore[] = [];
  for (const file of files) {
    const run = readJson<RunFile>(join(RESULTS_DIR, file));
    if (run.frozenSha256 !== truth.frozenSha256) {
      console.log(`skipped ${file}: it ran on a different frozen corpus`);
      continue;
    }
    scores.push(scoreRun(file, run, truth, matcher, texts));
  }
  const n = truth.plants.length;
  const conditions = [...new Set(scores.map((s) => s.condition))];
  const of = (condition: string) => scores.filter((s) => s.condition === condition);
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  const rows = conditions.map((condition) => {
    const runs = of(condition);
    return {
      condition,
      model: runs[0].model,
      runs: runs.length,
      detectedPerRun: runs.map((s) => s.detected.length),
      meanRecall: mean(runs.map((s) => s.detected.length / n)),
      detectedWithRelocationPerRun: runs.map((s) => s.detected.length + s.detectedAfterRelocation.length),
      meanRecallWithRelocation: mean(runs.map((s) => (s.detected.length + s.detectedAfterRelocation.length) / n)),
      meanRecallByType: Object.fromEntries(PLANT_TYPES.map((t) => [t, mean(runs.map((s) => s.recallByType[t]))])),
      controlsFlaggedPerRun: runs.map((s) => s.controlsFlagged.length),
      failedRequests: sum(runs.map((s) => s.failedRequests)),
      unansweredPlants: sum(runs.map((s) => s.unanswered.length)),
      meanGroundingRate: mean(runs.map((s) => s.groundingRate)),
      meanOtherFindings: mean(runs.map((s) => s.otherFindings)),
      meanRequests: mean(runs.map((s) => s.requests)),
      meanPromptTokens: mean(runs.map((s) => s.promptTokens)),
      meanLatencySeconds: mean(runs.map((s) => s.latencySeconds)),
    };
  });

  // Verdict: long context as scored; RAG (Savant) with plants on failed requests counted as detected.
  const longctx = of("longctx");
  const rag = of("rag-savant");
  const result = verdict(
    longctx.map((s) => s.detected.length),
    rag.map((s) => s.detected.length + s.unanswered.length),
    n,
  );

  // Per plant: in how many runs of each condition it was detected.
  const matrix = truth.plants.map((p) => ({
    id: p.id,
    type: p.type,
    note: p.note,
    ...Object.fromEntries(conditions.map((c) => [c, of(c).filter((s) => s.detected.includes(p.id)).length])),
  }));
  const fraction = (runs: RunScore[], plus: boolean) =>
    truth.plants.map((p) => (runs.length ? runs.filter((s) => s.detected.includes(p.id) || (plus && s.unanswered.includes(p.id))).length / runs.length : 0));
  const interval = longctx.length && rag.length ? bootstrap(fraction(longctx, false), fraction(rag, true)) : null;

  const table = [
    "| Condition | Model | Runs | Detected per run (of " + n + ") | Mean recall | " + PLANT_TYPES.join(" | ") + " | Controls flagged per run (of " + truth.controls.length + ") | Requests | Failed | Input tokens | Quote grounding |",
    "|---|---|---|---|---|" + PLANT_TYPES.map(() => "---|").join("") + "---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.condition} | ${r.model} | ${r.runs} | ${r.detectedPerRun.join(", ")} | **${pct(r.meanRecall)}** | ` +
        PLANT_TYPES.map((t) => pct(r.meanRecallByType[t])).join(" | ") +
        ` | ${r.controlsFlaggedPerRun.join(", ")} | ${Math.round(r.meanRequests)} | ${r.failedRequests} | ${Math.round(r.meanPromptTokens).toLocaleString("en-US")} | ${pct(r.meanGroundingRate)} |`,
    ),
  ].join("\n");
  const matrixTable = [
    "| Plant | Type | " + conditions.join(" | ") + " | What was changed |",
    "|---|---|" + conditions.map(() => "---|").join("") + "---|",
    ...matrix.map((m) => `| ${m.id} | ${m.type} | ${conditions.map((c) => `${(m as Record<string, unknown>)[c]}/${of(c).length}`).join(" | ")} | ${m.note.replace(/\|/g, "/")} |`),
  ].join("\n");
  const text = [
    table,
    "",
    `Planted contradictions: ${n}. Controls (consistent pairs): ${truth.controls.length}.`,
    `Hypothesis: **${result.status}** (${result.reason}).`,
    interval
      ? `95% interval, resampling the ${n} plants: long-context recall ${pct(interval.recallA[0])} to ${pct(interval.recallA[1])}, ` +
        `difference to RAG (Savant) ${(interval.difference[0] * 100).toFixed(1)} to ${(interval.difference[1] * 100).toFixed(1)} pp.`
      : "",
    "",
    "Exploratory, not part of the verdict: recall when a verbatim quote filed under the wrong block id is accepted",
    "(same rule for every condition): " +
      rows.map((r) => `${r.condition} ${r.detectedWithRelocationPerRun.join(", ")} of ${n} (${pct(r.meanRecallWithRelocation)})`).join("; ") +
      ".",
    "",
    "Runs that detected each plant:",
    "",
    matrixTable,
    "",
  ].join("\n");
  writeFileSync(
    join(RESULTS_DIR, "summary.json"),
    JSON.stringify({ frozenSha256: truth.frozenSha256, plants: n, controls: truth.controls.length, verdict: result, interval, conditions: rows, matrix, runs: scores }, null, 1) + "\n",
  );
  writeFileSync(join(RESULTS_DIR, "summary.md"), text);
  console.log(text);
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("bench/score.ts")) main();
