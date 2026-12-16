import { describe, expect, it } from "vitest";
import { Matcher, mulberry32, pieces, type Plant } from "./lib";
import { Bm25, buildChunks, buildClaims } from "./run-rag";
import { bootstrap, scoreRun, verdict, type RunFile } from "./score";

const filler = "Smith et al. (2020) write in \"T\": A total of 155 adults were randomised to cholecalciferol or placebo. [[cite:s0007]]";
const session = {
  events: [
    { seq: 1, kind: "user" as const, content: "What does s0007 conclude?", at: "" },
    { seq: 2, kind: "assistant" as const, content: "s0007, Smith et al. (2020), Journal. In the authors' words: A total of 155 adults were randomised.", at: "" },
    { seq: 3, kind: "assistant" as const, content: "s0009, Lee et al. (2019), Journal. In the authors' words: A total of 155 children were enrolled.", at: "" },
  ],
  documents: [{ did: "d02", title: "Two", text: `# Two\n\n${filler}\n\nSmith et al. (2020) enrolled 420 adults in their trial. [[cite:s0007]]` }],
};
const matcher = new Matcher(session);
const planted = session.documents[0].text.indexOf("Smith et al. (2020) enrolled");
const plant: Plant = {
  id: "p01",
  type: "draft_vs_source",
  a: { ref: "d02", start: planted, end: planted + 54, text: "" },
  b: { ref: "s0007", start: 5000, end: 5100, text: "" },
  originalValue: "155",
  note: "",
};
const draft = { ref: "d02", start: planted + 5, end: planted + 40, quote: "et al. (2020) enrolled 420 adults" };

describe("Matcher", () => {
  it("accepts the anchor sentence, in either order", () => {
    const anchor = { ref: "s0007", start: 5050, end: 5200, quote: "something else entirely" };
    expect(matcher.matches({ a: draft, b: anchor }, plant)).toBe(true);
    expect(matcher.matches({ a: anchor, b: draft }, plant)).toBe(true);
  });

  it("accepts another passage of the paper only when it shows the paper's own value", () => {
    expect(matcher.matches({ a: draft, b: { ref: "s0007", start: 10, end: 90, quote: "we randomised 155 adults" } }, plant)).toBe(true);
    expect(matcher.matches({ a: draft, b: { ref: "s0007", start: 10, end: 90, quote: "vitamin D is a secosteroid" } }, plant)).toBe(false);
    expect(matcher.matches({ a: draft, b: { ref: "s0008", start: 10, end: 90, quote: "we randomised 155 adults" } }, plant)).toBe(false);
  });

  it("accepts a filler block that reproduces the paper, and no other filler block", () => {
    const at = session.documents[0].text.indexOf("A total of 155");
    expect(matcher.matches({ a: draft, b: { ref: "d02", start: at, end: at + 30, quote: "A total of 155 adults were randomised" } }, plant)).toBe(true);
    expect(matcher.matches({ a: draft, b: { ref: "e2", start: 60, end: 100, quote: "A total of 155 adults were randomised" } }, plant)).toBe(true);
    expect(matcher.matches({ a: draft, b: { ref: "e3", start: 60, end: 100, quote: "A total of 155 children were enrolled" } }, plant)).toBe(false);
  });

  it("does not let the planted statement be its own evidence, and needs the planted passage", () => {
    expect(matcher.matches({ a: draft, b: draft }, plant)).toBe(false);
    const elsewhere = { ref: "d02", start: 0, end: 5, quote: "# Two" };
    expect(matcher.matches({ a: elsewhere, b: { ref: "s0007", start: 5050, end: 5200, quote: "x" } }, plant)).toBe(false);
  });

  it("needs both passages to be overlapped when both sides are synthetic", () => {
    const both: Plant = { ...plant, type: "draft_vs_draft", a: { ref: "d02", start: 100, end: 200, text: "" }, b: { ref: "d05", start: 40, end: 90, text: "" }, originalValue: undefined };
    expect(matcher.matches({ a: { ref: "d02", start: 120, end: 130, quote: "" }, b: { ref: "d05", start: 80, end: 140, quote: "" } }, both)).toBe(true);
    expect(matcher.matches({ a: { ref: "d02", start: 120, end: 130, quote: "" }, b: { ref: "d05", start: 90, end: 140, quote: "" } }, both)).toBe(false);
  });
});

describe("scoreRun", () => {
  const control: Plant = { ...plant, id: "c01", a: { ref: "d02", start: 10, end: 60, text: "" }, b: { ref: "s0011", start: 0, end: 50, text: "" } };
  const finding = (a: object, b: object) => ({ a, b }) as unknown as RunFile["findings"][number];
  const base: RunFile = { condition: "rag-savant", model: "m", run: 1, frozenSha256: "", requests: 2, usage: null, latencySeconds: 0, rawCount: 0, groundingRate: 1, findings: [] };

  it("separates detections, false alarms on controls and other findings", () => {
    const run = {
      ...base,
      findings: [
        finding(draft, { ref: "s0007", start: 5050, end: 5200, quote: "x" }),
        finding({ ref: "d02", start: 20, end: 40, quote: "x" }, { ref: "s0011", start: 10, end: 30, quote: "x" }),
        finding({ ref: "d09", start: 0, end: 10, quote: "x" }, { ref: "s0300", start: 0, end: 10, quote: "x" }),
      ],
    };
    const score = scoreRun("f", run, { plants: [plant], controls: [control] }, matcher);
    expect(score.detected).toEqual(["p01"]);
    expect(score.controlsFlagged).toEqual(["c01"]);
    expect(score.otherFindings).toBe(1);
  });

  it("lists a missed plant whose request failed", () => {
    const score = scoreRun("f", { ...base, failedClaims: [{ ref: "d02", start: planted, end: planted + 80 }] }, { plants: [plant], controls: [] }, matcher);
    expect(score.detected).toEqual([]);
    expect(score.unanswered).toEqual(["p01"]);
  });
});

describe("Bm25", () => {
  it("ranks the document that shares the rare terms first and honours skip", () => {
    const index = new Bm25(["vitamin d and bone density in adults", "cholecalciferol 4000 IU reduced fracture risk", "vitamin d and mood"]);
    expect(index.search("fracture risk with cholecalciferol", 2)[0]).toBe(1);
    expect(index.search("fracture risk with cholecalciferol", 2, (i) => i === 1)).not.toContain(1);
  });
});

describe("chunks and claims", () => {
  const ledger = {
    projectId: "t",
    projectTitle: "t",
    sources: [{ sid: "s0001", kind: "provider" as const, title: "Calcifediol trial", authors: ["Smith J"], year: 2020, doi: null, url: null, license: null, container: null, text: "x ".repeat(5000) }],
    events: [
      { seq: 1, kind: "user" as const, content: "What does s0001 conclude about the primary outcome of the trial?", at: "" },
      { seq: 2, kind: "assistant" as const, content: "s0001 found no significant difference between the two groups at twelve weeks.", at: "" },
    ],
    documents: [{ did: "d01", title: "One", text: "# One\n\nThe review included forty-two randomised trials published between 2010 and 2024 in adults." }],
  };

  it("cuts sources into chunks of about 1K tokens and treats questions as non-claims", () => {
    const chunks = buildChunks(ledger);
    expect(chunks.filter((c) => c.ref === "s0001").length).toBe(3);
    expect(chunks.every((c) => c.text.length <= 4000)).toBe(true);
    const claims = buildClaims(ledger);
    expect(claims.map((c) => c.ref)).toEqual(["d01", "e2"]);
    expect(ledger.documents[0].text.slice(claims[0].start, claims[0].end)).toBe(claims[0].text);
  });

  it("makes every chunk of a source findable by the source id and title", () => {
    const chunks = buildChunks(ledger);
    const index = new Bm25(chunks.map((c) => c.indexed));
    expect(index.search("s0001 calcifediol", 10).filter((i) => chunks[i].ref === "s0001").length).toBe(3);
  });

  it("splits text without losing or repeating characters", () => {
    const text = Array.from({ length: 400 }, (_, i) => `line ${i} of the text`).join("\n");
    const parts = pieces(text, 1000);
    expect(parts.map((p) => p.text).join("")).toBe(text);
    expect(parts.every((p) => text.startsWith(p.text, p.start))).toBe(true);
  });
});

describe("verdict", () => {
  it("applies the pre-registered thresholds on whole counts", () => {
    expect(verdict([32, 32], [12, 12, 12], 40).status).toBe("incomplete");
    expect(verdict([32, 34, 36], [20, 22, 24], 40).status).toBe("confirmed");
    expect(verdict([32, 32, 32], [28, 28, 28], 40).status).toBe("refuted");
    expect(verdict([24, 24, 24], [4, 4, 4], 40).status).toBe("refuted");
  });

  it("counts a result exactly on both thresholds as confirmed", () => {
    expect(verdict([28, 28, 28], [20, 20, 20], 40).status).toBe("confirmed");
    expect(verdict([28, 28, 27], [20, 20, 20], 40).status).toBe("refuted");
  });
});

describe("bootstrap and prng", () => {
  it("gives an interval around the observed values", () => {
    const a = Array.from({ length: 40 }, (_, i) => (i < 30 ? 1 : 0));
    const b = Array.from({ length: 40 }, (_, i) => (i < 10 ? 1 : 0));
    const { recallA, difference } = bootstrap(a, b, 2000);
    expect(recallA[0]).toBeLessThan(0.75);
    expect(recallA[1]).toBeGreaterThan(0.75);
    expect(difference[0]).toBeLessThan(0.5);
    expect(difference[1]).toBeGreaterThan(0.5);
    expect(difference[0]).toBeGreaterThan(0.2);
  });

  it("is reproducible", () => {
    const a = mulberry32(7);
    const b = mulberry32(7);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});
