import { estimateTokens, type Calibration } from "../ledger/budget";
import { QuoteIndex, refKind, type GroundedLocator } from "../ledger/quotes";
import type { Ledger } from "../ledger/schema";
import { serializeLedger, sha256 } from "../ledger/serialize";
import { complete, type ReasoningEffort, type SavantUsage } from "../savant/client";
import { CONTRADICTION_TYPES, findingsSchema, type ContradictionType, type RawFinding } from "./schemas";

/**
 * Reviewer / Consistency agent. One request sees every source, the whole
 * discussion and the whole draft, and reports statements that cannot both be
 * true. Nothing is retrieved or pre-filtered: the pairs that contradict each
 * other are usually not similar in wording, which is what makes this hard for
 * a retrieval pipeline.
 */

export const REVIEWER_TASK = `
You are the Reviewer / Consistency agent. Audit the whole project for contradictions.

Compare, across the entire material:
- the draft against the sources it relies on (draft_vs_source)
- the draft against decisions and facts agreed in the discussion history (draft_vs_history)
- statements made in the discussion history against the sources (history_vs_source)
- one part of the draft against another part, including different chapters (draft_vs_draft)
- one source against another source on the same question (source_vs_source)

A contradiction means two passages that cannot both be correct: different numbers, dates,
sample sizes, doses, effect directions, significance, populations, definitions, attributions
(who found what), or a draft statement that departs from a decision recorded in the history.
Differences in wording, level of detail or emphasis are not contradictions. Two studies that
report different results for different populations or designs are a contradiction only if a
passage presents them as the same thing.

Work through the draft claim by claim and through the history decision by decision, and check
each against everything else. Report every contradiction you can support; do not stop at the
most obvious ones.

For each finding give two passages, one from each side. Each quote must be copied character
for character from the block named in "ref", as one contiguous span of 8 to 60 words that
contains the conflicting statement itself. A finding whose quotes cannot be located in the
material is discarded, so never paraphrase, shorten with ellipses, or merge distant sentences.
If there are no contradictions, return an empty list.
`.trim();

export interface Finding {
  id: string;
  type: ContradictionType;
  severity: "high" | "medium" | "low";
  a: GroundedLocator & { says: string };
  b: GroundedLocator & { says: string };
  explanation: string;
  suggestedFix: string;
}

export interface RejectedFinding {
  raw: RawFinding;
  reason: string;
}

export interface GroundingResult {
  findings: Finding[];
  rejected: RejectedFinding[];
  /** Share of returned findings whose two quotes were both located. */
  groundingRate: number;
  /** Findings kept only because a quote was found under another block id than the one named. */
  relocated: number;
}

export interface GroundingOptions {
  /**
   * A verbatim quote filed under the wrong history turn or chapter is moved to
   * the block that holds it instead of being discarded. Off by default: the
   * pre-registered benchmark was run with strict grounding.
   */
  relocate?: boolean;
}

export function parseFindings(content: string): RawFinding[] {
  const parsed = JSON.parse(content) as { findings?: unknown };
  if (!Array.isArray(parsed.findings)) throw new Error("Reviewer output has no findings array.");
  return parsed.findings as RawFinding[];
}

/** Keep only findings whose two quotes exist verbatim where they claim to be. */
export function groundFindings(ledger: Ledger, raw: RawFinding[], options: GroundingOptions = {}): GroundingResult {
  const index = new QuoteIndex(ledger);
  const findings: Finding[] = [];
  const rejected: RejectedFinding[] = [];
  const seen = new Set<string>();
  let relocated = 0;
  for (const item of raw) {
    if (!CONTRADICTION_TYPES.includes(item.type)) {
      rejected.push({ raw: item, reason: `unknown type ${String(item.type)}` });
      continue;
    }
    const sides = [item.claim_a, item.claim_b];
    const place = (c: RawFinding["claim_a"]) => (options.relocate ? index.locate(c) : index.ground(c));
    const unknown = sides.find(
      (c) => !c || ((!refKind(c.ref) || index.textOf(c.ref) === null) && !(options.relocate && c.quote && place(c))),
    );
    if (unknown || !item.claim_a || !item.claim_b) {
      rejected.push({ raw: item, reason: `unknown ref ${unknown?.ref ?? "(missing)"}` });
      continue;
    }
    const a = place(item.claim_a);
    const b = place(item.claim_b);
    if (!a || !b) {
      rejected.push({ raw: item, reason: `quote not found in ${!a ? item.claim_a.ref : item.claim_b.ref}` });
      continue;
    }
    const moved = a.ref !== item.claim_a.ref || b.ref !== item.claim_b.ref;
    if (a.ref === b.ref && a.start === b.start) {
      rejected.push({ raw: item, reason: "both quotes are the same passage" });
      continue;
    }
    const key = [`${a.ref}:${a.start}`, `${b.ref}:${b.start}`].sort().join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    if (moved) relocated += 1;
    findings.push({
      id: `f-${sha256(key).slice(0, 10)}`,
      type: item.type,
      severity: item.severity,
      a: { ...a, says: item.claim_a.says },
      b: { ...b, says: item.claim_b.says },
      explanation: item.explanation,
      suggestedFix: item.suggested_fix,
    });
  }
  return {
    findings,
    rejected,
    groundingRate: raw.length ? (raw.length - rejected.length) / raw.length : 1,
    relocated,
  };
}

export interface ReviewRun extends GroundingResult {
  usage: SavantUsage | null;
  latencyMs: number;
  prefixHash: string;
  chars: number;
  rawCount: number;
}

export async function runReview(
  ledger: Ledger,
  options: {
    calibration?: Calibration;
    effort?: ReasoningEffort;
    maxTokens?: number;
    cacheKey?: string;
    task?: string;
    metadata?: Record<string, string>;
    relocate?: boolean;
    /** The author's own SubQ key; the server's key is used without it. */
    apiKey?: string;
  } = {},
): Promise<ReviewRun> {
  const serialized = serializeLedger(ledger, options.task ?? REVIEWER_TASK);
  const result = await complete({
    messages: serialized.messages,
    estimatedInputTokens: estimateTokens(serialized.chars.total, options.calibration),
    cacheKey: options.cacheKey ?? `project-${ledger.projectId}`,
    effort: options.effort ?? "high",
    maxTokens: options.maxTokens ?? 90_000,
    jsonSchema: findingsSchema,
    metadata: { agent: "reviewer", ...options.metadata },
    apiKey: options.apiKey,
  });
  if (result.finishReason === "length") {
    throw new Error("Reviewer output was cut off by max_tokens; raise the output reserve.");
  }
  const raw = parseFindings(result.content);
  return {
    ...groundFindings(ledger, raw, { relocate: options.relocate }),
    usage: result.usage,
    latencyMs: result.latencyMs,
    prefixHash: serialized.prefixHash,
    chars: serialized.chars.total,
    rawCount: raw.length,
  };
}
