import { describe, expect, it } from "vitest";
import { findQuote } from "../ledger/quotes";
import type { Ledger } from "../ledger/schema";
import { groundFindings, parseFindings } from "./reviewer";
import type { RawFinding } from "./schemas";

const ledger: Ledger = {
  projectId: "p1",
  projectTitle: "Thesis",
  sources: [
    {
      sid: "s0001",
      kind: "file",
      title: "Trial",
      authors: [],
      year: 2024,
      doi: null,
      url: null,
      license: null,
      container: null,
      text: "The study involved 323 participants of the trial,\nrandomly assigned to either 12,000 or 24,000 IU monthly – for 12 months.",
    },
  ],
  events: [{ seq: 4, kind: "user", content: "We agreed to report doses in IU per month, not per day.", at: "t" }],
  documents: [
    { did: "d01", title: "Bab 2", text: "The trial enrolled 332 participants who received vitamin D monthly for 12 months." },
  ],
};

const finding = (over: Partial<RawFinding> = {}): RawFinding => ({
  type: "draft_vs_source",
  severity: "high",
  claim_a: { ref: "d01", quote: "The trial enrolled 332 participants who received vitamin D", says: "332 participants" },
  claim_b: { ref: "s0001", quote: "The study involved 323 participants of the trial", says: "323 participants" },
  explanation: "Sample size differs.",
  suggested_fix: "Use 323.",
  ...over,
});

describe("findQuote", () => {
  it("matches across line breaks, typographic dashes and case", () => {
    const text = ledger.sources[0].text;
    const m = findQuote(text, "the trial, randomly assigned to either 12,000 or 24,000 IU monthly - for 12 months");
    expect(m).not.toBeNull();
    expect(text.slice(m!.start, m!.end)).toContain("randomly assigned");
    expect(text.slice(m!.start, m!.end).endsWith("12 months")).toBe(true);
  });

  it("rejects paraphrases, changed numbers and tiny fragments", () => {
    const text = ledger.sources[0].text;
    expect(findQuote(text, "The study involved 332 participants of the trial")).toBeNull();
    expect(findQuote(text, "323 people took part in the study")).toBeNull();
    expect(findQuote(text, "the")).toBeNull();
  });
});

describe("groundFindings", () => {
  it("accepts a finding whose two quotes are verbatim and returns offsets", () => {
    const { findings, rejected, groundingRate } = groundFindings(ledger, [finding()]);
    expect(rejected).toHaveLength(0);
    expect(groundingRate).toBe(1);
    expect(findings[0].a.kind).toBe("document");
    expect(findings[0].b.kind).toBe("source");
    expect(ledger.sources[0].text.slice(findings[0].b.start, findings[0].b.end)).toBe(
      "The study involved 323 participants of the trial",
    );
  });

  it("drops findings with an invented quote, an unknown ref or the wrong block", () => {
    const { findings, rejected, groundingRate } = groundFindings(ledger, [
      finding({ claim_b: { ref: "s0001", quote: "The study involved 400 participants of the trial", says: "" } }),
      finding({ claim_b: { ref: "s0999", quote: "The study involved 323 participants of the trial", says: "" } }),
      finding({ claim_b: { ref: "e4", quote: "The study involved 323 participants of the trial", says: "" } }),
      finding(),
    ]);
    expect(findings).toHaveLength(1);
    expect(rejected.map((r) => r.reason)).toEqual([
      "quote not found in s0001",
      "unknown ref s0999",
      "quote not found in e4",
    ]);
    expect(groundingRate).toBe(0.25);
  });

  it("deduplicates the same pair reported twice in either order", () => {
    const f = finding();
    const swapped = finding({ claim_a: f.claim_b, claim_b: f.claim_a });
    expect(groundFindings(ledger, [f, swapped]).findings).toHaveLength(1);
  });

  it("grounds quotes from history events", () => {
    const { findings } = groundFindings(ledger, [
      finding({
        type: "draft_vs_history",
        claim_b: { ref: "e4", quote: "We agreed to report doses in IU per month, not per day.", says: "" },
      }),
    ]);
    expect(findings[0].b.kind).toBe("event");
  });
});

describe("groundFindings with relocate", () => {
  const misfiled = finding({
    type: "draft_vs_history",
    claim_a: { ref: "d02", quote: "The trial enrolled 332 participants who received vitamin D", says: "" },
    claim_b: { ref: "e5", quote: "We agreed to report doses in IU per month, not per day.", says: "" },
  });

  it("moves a verbatim quote to the history turn or chapter that holds it", () => {
    expect(groundFindings(ledger, [misfiled]).findings).toHaveLength(0);
    const { findings, rejected, relocated } = groundFindings(ledger, [misfiled], { relocate: true });
    expect(rejected).toHaveLength(0);
    expect(relocated).toBe(1);
    expect(findings[0].a.ref).toBe("d01");
    expect(findings[0].b.ref).toBe("e4");
    expect(findings[0].b.kind).toBe("event");
  });

  it("still drops invented quotes and quotes filed under the wrong source", () => {
    const { findings, rejected, relocated } = groundFindings(
      ledger,
      [
        finding({ claim_a: { ref: "d01", quote: "The trial enrolled 900 participants who received vitamin D", says: "" } }),
        finding({ claim_b: { ref: "s0999", quote: "The study involved 323 participants of the trial", says: "" } }),
        finding(),
      ],
      { relocate: true },
    );
    expect(findings).toHaveLength(1);
    expect(relocated).toBe(0);
    expect(rejected.map((r) => r.reason)).toEqual(["quote not found in d01", "unknown ref s0999"]);
  });
});

describe("parseFindings", () => {
  it("parses the structured output and rejects a wrong shape", () => {
    expect(parseFindings(JSON.stringify({ findings: [finding()] }))).toHaveLength(1);
    expect(() => parseFindings(JSON.stringify({ items: [] }))).toThrow();
  });
});
