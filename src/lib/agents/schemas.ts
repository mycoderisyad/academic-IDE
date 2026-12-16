/**
 * JSON Schemas for Savant structured outputs. SubQ requires: root object,
 * every property listed in `required`, `additionalProperties: false` on each
 * object (docs/vendor/subq-structured-outputs.md).
 */

export const CONTRADICTION_TYPES = [
  "draft_vs_source",
  "draft_vs_history",
  "history_vs_source",
  "draft_vs_draft",
  "source_vs_source",
] as const;

export type ContradictionType = (typeof CONTRADICTION_TYPES)[number];

export interface RawClaim {
  ref: string;
  quote: string;
  says: string;
}

export interface RawFinding {
  type: ContradictionType;
  severity: "high" | "medium" | "low";
  claim_a: RawClaim;
  claim_b: RawClaim;
  explanation: string;
  suggested_fix: string;
}

const claim = {
  type: "object",
  additionalProperties: false,
  required: ["ref", "quote", "says"],
  properties: {
    ref: {
      type: "string",
      description: "Id of the block the quote comes from: a source (s0012), a draft document (d01) or a history event (e45).",
    },
    quote: {
      type: "string",
      description:
        "Verbatim passage copied character for character from that block, 8 to 60 words, containing the conflicting statement. One contiguous span.",
    },
    says: { type: "string", description: "What this passage asserts, in one short sentence." },
  },
} as const;

export const findingsSchema = {
  name: "contradiction_findings",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["findings"],
    properties: {
      findings: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["type", "severity", "claim_a", "claim_b", "explanation", "suggested_fix"],
          properties: {
            type: { type: "string", enum: [...CONTRADICTION_TYPES] },
            severity: { type: "string", enum: ["high", "medium", "low"] },
            claim_a: claim,
            claim_b: claim,
            explanation: {
              type: "string",
              description: "Why the two passages cannot both be right, in one or two sentences.",
            },
            suggested_fix: {
              type: "string",
              description: "What the author should change or check, in one sentence.",
            },
          },
        },
      },
    },
  },
} as const;
