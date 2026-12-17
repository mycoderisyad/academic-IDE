import type { DraftBlock } from "../doc/tiptap";
import { estimateTokens, type Calibration } from "../ledger/budget";
import { QuoteIndex } from "../ledger/quotes";
import type { Ledger } from "../ledger/schema";
import { serializeLedger } from "../ledger/serialize";
import { complete, type SavantUsage } from "../savant/client";

/**
 * Writer and Citation agents. Both read the whole ledger and must back every
 * factual sentence with a verbatim passage. Passages that cannot be located
 * in the named source are removed before anything reaches the document, and
 * the sentence is flagged as unsupported instead.
 */

const cite = {
  type: "object",
  additionalProperties: false,
  required: ["ref", "quote"],
  properties: {
    ref: { type: "string", description: "Source id, e.g. s0012." },
    quote: {
      type: "string",
      description:
        "Verbatim passage of 8 to 50 words copied character for character from that source, which supports the sentence. One contiguous span.",
    },
  },
} as const;

const draftSchema = {
  name: "draft_proposal",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["summary", "blocks"],
    properties: {
      summary: { type: "string", description: "One sentence telling the author what you wrote and why." },
      blocks: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["type", "level", "sentences"],
          properties: {
            type: { type: "string", enum: ["heading", "paragraph"] },
            level: { type: "integer", description: "Heading level 1 to 3. Use 1 for paragraphs." },
            sentences: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["text", "citations"],
                properties: {
                  text: { type: "string", description: "One sentence, without citation markers." },
                  citations: { type: "array", items: cite },
                },
              },
            },
          },
        },
      },
    },
  },
} as const;

const supportSchema = {
  name: "citation_support",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["supported", "note", "citations"],
    properties: {
      supported: { type: "boolean", description: "True only if a source in the project states this." },
      note: {
        type: "string",
        description: "One sentence: what the sources say about the claim, or why nothing supports it.",
      },
      citations: { type: "array", items: cite },
    },
  },
} as const;

const WRITER_TASK = (instruction: string, target: string, guide = "", headings: string[] = []) =>
  `
You are the Writer agent. Write academic prose for the draft document ${target}.

Author's instruction: ${instruction}

Requirements:
- Stay consistent with the sources, with every decision recorded in the discussion history, and
  with what the draft already says elsewhere (terms, numbers, scope, structure).
- Write in the language and register the draft and the author already use.
- Every sentence that states a fact from a source carries at least one citation: the source id
  and a verbatim passage from that source that supports the sentence. Copy the passage character
  for character as one contiguous span. A citation whose passage cannot be found is deleted.
- Do not state anything the sources do not support. Sentences that are your own framing or
  transition need no citation.
- Return only new text to insert. Do not repeat text that is already in the draft.
- When your text belongs under a heading the document already has, repeat that heading exactly
  as it is written there (same number, same wording, same language, even when your prose is in
  another language) and put the text below it: the editor files the text under the existing
  heading. Never renumber, reword or translate an existing heading, and do not return a heading
  you have no text for.${
    headings.length
      ? `\n- Headings the document has now, in order: ${headings.map((h) => `"${h}"`).join(", ")}. A level 1 heading that is only a stand-in ("Title", "Paper Title") is replaced by the real title when you return one as a level 1 heading.`
      : ""
  }
- Do not copy footnote or reference markers such as [34] from a source into your sentences.
- Write mathematics as LaTeX between dollar signs inside the sentence, for example $r = 0.42$
  or $\\bar{x} = \\frac{1}{n}\\sum x_i$. It is shown as a typeset formula.
- Sentence text is prose only, paraphrased in the draft's language. Never put source ids,
  [[cite:...]] markers or the verbatim passage inside the sentence; they belong in "citations".
- The editor formats citations and the reference list in the project's citation style. Never
  type (Author, year) or [1] yourself.
${guide ? `\n${guide}\n` : ""}`.trim();

const CITATION_TASK = (claim: string) =>
  `
You are the Citation agent. The author wrote this sentence in the draft and needs evidence for it:

"${claim}"

Search ALL sources. If one or more sources state this, return up to three citations: the source id
and a verbatim passage that supports the sentence, copied character for character as one
contiguous span. Prefer the passage closest to the claim, and primary findings over passing
mentions. If the sources contradict the sentence or do not address it, set supported to false,
return no citations, and say in the note what the sources actually state.
`.trim();

interface RawCite {
  ref: string;
  quote: string;
}

export interface GroundedCite {
  sid: string;
  quote: string;
  start: number;
  end: number;
}

function ground(index: QuoteIndex, raw: RawCite[]): { kept: GroundedCite[]; dropped: number } {
  const kept: GroundedCite[] = [];
  let dropped = 0;
  for (const c of raw ?? []) {
    const hit = /^s\d+$/.test(c.ref) ? index.ground(c) : null;
    if (hit) kept.push({ sid: hit.ref, quote: c.quote, start: hit.start, end: hit.end });
    else dropped += 1;
  }
  return { kept, dropped };
}

interface Common {
  /** Conventions of the project's template, see writerGuide(). */
  guide?: string;
  calibration?: Calibration;
  cacheKey?: string;
  effort?: "low" | "high" | "max";
  /** The author's own SubQ key; the server's key is used without it. */
  apiKey?: string;
  /** Aborts the request when the author stops it. */
  signal?: AbortSignal;
}

export interface DraftProposal {
  summary: string;
  blocks: DraftBlock[];
  /** Citations removed because their passage was not found in the source. */
  droppedCitations: number;
  usage: SavantUsage | null;
  latencyMs: number;
  chars: number;
}

export async function runWriter(
  ledger: Ledger,
  instruction: string,
  targetDid: string,
  options: Common = {},
): Promise<DraftProposal> {
  const target = ledger.documents.find((d) => d.did === targetDid);
  const serialized = serializeLedger(
    ledger,
    WRITER_TASK(
      instruction,
      target ? `${target.did} ("${target.title}")` : targetDid,
      options.guide,
      // The draft is stored as text with Markdown-style heading lines.
      (target?.text.match(/^#{1,3} .+$/gm) ?? []).map((line) => line.replace(/^#+ /, "").trim()),
    ),
  );
  const result = await complete({
    messages: serialized.messages,
    estimatedInputTokens: estimateTokens(serialized.chars.total, options.calibration),
    cacheKey: options.cacheKey ?? `project-${ledger.projectId}`,
    // Measured: "high" spent 9K reasoning tokens (4 minutes) on a two-paragraph section.
    effort: options.effort ?? "low",
    maxTokens: 90_000,
    jsonSchema: draftSchema,
    metadata: { agent: "writer" },
    apiKey: options.apiKey,
    signal: options.signal,
  });
  if (result.finishReason === "length") throw new Error("The Writer's answer was cut off; ask for a shorter section.");
  const parsed = JSON.parse(result.content) as {
    summary: string;
    blocks: { type: "heading" | "paragraph"; level: number; sentences: { text: string; citations: RawCite[] }[] }[];
  };
  if (!parsed.blocks?.some((b) => b.sentences?.some((x) => x.text?.trim()))) {
    console.warn("[writer] empty proposal. Reasoning:\n" + (result.reasoning ?? "(none returned)").slice(-3000));
    throw new Error("The Writer returned no text. Ask again, or make the instruction more specific.");
  }
  const index = new QuoteIndex(ledger);
  let droppedCitations = 0;
  const blocks: DraftBlock[] = (parsed.blocks ?? []).map((b) => ({
    type: b.type === "heading" ? "heading" : "paragraph",
    level: (Math.min(3, Math.max(1, b.level || 1)) as 1 | 2 | 3),
    sentences: (b.sentences ?? []).map((s) => {
      const { kept, dropped } = ground(index, s.citations);
      droppedCitations += dropped;
      return { text: s.text.replace(/\s*\[\[cite:[^\]]*\]\]/g, "").trim(), citations: kept };
    }),
  }));
  return {
    summary: parsed.summary ?? "",
    blocks,
    droppedCitations,
    usage: result.usage,
    latencyMs: result.latencyMs,
    chars: serialized.chars.total,
  };
}

export interface SupportResult {
  supported: boolean;
  note: string;
  citations: GroundedCite[];
  droppedCitations: number;
  usage: SavantUsage | null;
  latencyMs: number;
  chars: number;
}

export async function findSupport(ledger: Ledger, claim: string, options: Common = {}): Promise<SupportResult> {
  const serialized = serializeLedger(ledger, CITATION_TASK(claim.replace(/"/g, "'").slice(0, 1200)));
  const result = await complete({
    messages: serialized.messages,
    estimatedInputTokens: estimateTokens(serialized.chars.total, options.calibration),
    cacheKey: options.cacheKey ?? `project-${ledger.projectId}`,
    effort: "high",
    maxTokens: 40_000,
    jsonSchema: supportSchema,
    metadata: { agent: "citation" },
    apiKey: options.apiKey,
    signal: options.signal,
  });
  const parsed = JSON.parse(result.content) as { supported: boolean; note: string; citations: RawCite[] };
  const { kept, dropped } = ground(new QuoteIndex(ledger), parsed.citations);
  return {
    supported: Boolean(parsed.supported) && kept.length > 0,
    note: parsed.note ?? "",
    citations: kept,
    droppedCitations: dropped,
    usage: result.usage,
    latencyMs: result.latencyMs,
    chars: serialized.chars.total,
  };
}
