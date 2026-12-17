import { plottedInQuotes, toFigure } from "../doc/figure";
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
    required: ["summary", "blocks", "tables", "figures"],
    properties: {
      summary: { type: "string", description: "One sentence telling the author what you wrote and why." },
      blocks: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["type", "level", "sentences"],
          properties: {
            type: {
              type: "string",
              enum: ["heading", "paragraph", "table", "figure"],
              description: "One block per heading and one per paragraph. \"table\" and \"figure\" mark the place of a table or figure; their content is given in \"tables\" and \"figures\".",
            },
            level: { type: "integer", description: "Heading level 1 to 3. Use 1 for every other block." },
            sentences: {
              type: "array",
              description: "A heading: its text as one sentence. A paragraph: its sentences. A table or figure: its caption.",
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
      tables: {
        type: "array",
        description: "The content of the blocks of type \"table\", in the same order: the first entry belongs to the first table block. Empty when there is no table.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["header", "rows"],
          properties: {
            header: { type: "array", items: { type: "string" }, description: "The column headings." },
            rows: { type: "array", items: { type: "array", items: { type: "string" } }, description: "The rows, each as wide as the header." },
          },
        },
      },
      figures: {
        type: "array",
        description: "What to draw for the blocks of type \"figure\", in the same order. Empty when there is no figure.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["kind", "xLabel", "yLabel", "categories", "series"],
          properties: {
            kind: { type: "string", enum: ["bar", "line", "flow"] },
            xLabel: { type: "string", description: "Axis title with the unit in parentheses, e.g. \"Time awake (h)\". Empty for a flow diagram." },
            yLabel: { type: "string", description: "Axis title with the unit in parentheses. Empty for a flow diagram." },
            categories: {
              type: "array",
              items: { type: "string" },
              description: "Bar or line chart: the names along the x axis, in order. Flow diagram: the steps in order, each a short phrase (2 to 9 steps).",
            },
            series: {
              type: "array",
              description: "Bar or line chart: 1 to 5 series, each with one value per category. Empty for a flow diagram.",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["name", "values"],
                properties: { name: { type: "string" }, values: { type: "array", items: { type: "number" } } },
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

const WRITER_TASK = (instruction: string, target: string, guide = "", headings: string[] = [], leadIns: string[] = []) =>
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
- Write the paper itself, for its readers. Never mention the project, "the sources in this
  project", the workspace, the Writer or the conversation with the author. A paper built on
  literature alone is a review: it speaks of "the reviewed studies", and describes how the
  literature was searched only as far as the history records it.
- Never invent the author's own data, participants, experiments or results, and never present a
  source's findings as measurements the author made. Sections that need the author's own data
  and have none are left out, and the summary says so. The same holds for what only the author
  knows: author names, affiliations, funding and acknowledgments are written only when the
  author gave them, never as a placeholder.
- Develop every section: paragraphs that compare the studies, give their concrete numbers,
  samples, conditions and units, and name limits and open questions. No filler, no paragraph
  that only announces what the next one will say. Keep to the length the instruction asks for.
- Return only new text to insert. Do not repeat text that is already in the draft.
- One block per heading and one block per paragraph, in reading order. A heading block holds
  only the heading; text never shares a block with a heading or with another paragraph.
- When your text belongs under a heading the document already has, repeat that heading exactly
  as it is written there (same number, same wording, same language, even when your prose is in
  another language) and put the text below it: the editor files the text under the existing
  heading. Never renumber, reword or translate an existing heading, and do not return a heading
  you have no text for.${
    headings.length
      ? `\n- Headings the document has now, in order: ${headings.map((h) => `"${h}"`).join(", ")}. A level 1 heading that is only a stand-in ("Title", "Paper Title") is replaced by the real title when you return one as a level 1 heading.`
      : ""
  }
${
    leadIns.length
      ? `- The document has these run-in lines waiting for text: ${leadIns.map((l) => `"${l}"`).join(", ")}. Write each as one paragraph that begins with exactly that line, the text following on the same line ("${leadIns[0]}Text…"). Never make such a line a heading or a block of its own.\n`
      : ""
  }- Tables and figures. A paper shows what it compares. Where the sources give comparable facts
  about several studies or conditions (design, sample, measure, reported value), add a block of
  type "table". Where they give numbers worth seeing next to each other (a value across
  conditions, groups or time), add a block of type "figure" with a "bar" or "line" chart. A
  process, a framework or a selection procedure of several steps can be a figure of kind "flow".
  A complete paper normally has one to three tables and one to three figures; a single short
  section may have none. Put each right after the paragraph that first refers to it, and refer
  to every one in the text by its number ("as Table I shows", "see Fig. 2").
- A table or a figure is a block of its own at the place where it belongs; what it contains
  goes into "tables" or "figures", one entry per such block, in the same order.
- For a table or a figure, "sentences" holds the caption only, without the values. It begins with the label and number in
  the convention of the format ("TABLE I" and "Fig. 1." in an IEEE paper; "Table 1" and
  "Figure 1" elsewhere, translated when the draft is not in English), continues the numbering
  the draft already has, and carries the citations of everything shown. Table cells are short:
  words, numbers and units, no citation markers.
- Every value in a table or a chart is taken from a source. A chart is deleted unless each
  plotted number stands literally in one of the passages quoted in its caption, so quote the
  passages that contain the numbers. A table that contains numbers is deleted when none of its
  caption's citations can be verified. Never estimate, interpolate or make up a value.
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
    // The id sometimes arrives dressed up ("[s0012]", "S0012"); the passage must still be in that source.
    const ref = String(c.ref ?? "").match(/s\d+/i)?.[0].toLowerCase();
    const hit = ref ? index.ground({ ...c, ref }) : null;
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
  /** Tables and figures removed because their values could not be traced to a quoted passage. */
  droppedFigures: number;
  usage: SavantUsage | null;
  latencyMs: number;
  chars: number;
}

interface RawBlock {
  type: "heading" | "paragraph" | "table" | "figure";
  level: number;
  sentences: { text: string; citations: RawCite[] }[];
}

interface RawTable {
  header?: unknown[];
  rows?: unknown[][];
}

const cell = (value: unknown) => String(value ?? "").replace(/\s*\[\[cite:[^\]]*\]\]/g, "").replace(/\s+/g, " ").trim();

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
      // Run-in lines of a template that nothing was written for yet: "Abstract—", "Keywords:".
      target?.text.match(/^\p{L}[\p{L} ]{2,30}(?:—|:)$/gmu) ?? [],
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
  const parsed = JSON.parse(result.content) as { summary: string; blocks: RawBlock[]; tables?: RawTable[]; figures?: unknown[] };
  if (!parsed.blocks?.some((b) => b.sentences?.some((x) => x.text?.trim()))) {
    console.warn("[writer] empty proposal. Reasoning:\n" + (result.reasoning ?? "(none returned)").slice(-3000));
    throw new Error("The Writer returned no text. Ask again, or make the instruction more specific.");
  }
  const index = new QuoteIndex(ledger);
  let droppedCitations = 0;
  let droppedFigures = 0;
  // The k-th table block takes the k-th entry of "tables"; figures likewise.
  const tables = [...(parsed.tables ?? [])];
  const figures = [...(parsed.figures ?? [])];
  const blocks: DraftBlock[] = [];
  for (const b of parsed.blocks ?? []) {
    const sentences = (b.sentences ?? []).map((s) => {
      const { kept, dropped } = ground(index, s.citations);
      droppedCitations += dropped;
      return { text: s.text.replace(/\s*\[\[cite:[^\]]*\]\]/g, "").trim(), citations: kept };
    });
    const quotes = sentences.flatMap((s) => s.citations.map((c) => c.quote));
    if (b.type === "table") {
      const table = tables.shift();
      const header = (table?.header ?? []).map(cell);
      const rows = (table?.rows ?? [])
        .map((r) => (Array.isArray(r) ? r : []).map(cell))
        .filter((r) => r.some(Boolean))
        // Every row as wide as the header.
        .map((r) => header.map((_, i) => r[i] ?? ""));
      const numeric = rows.some((r) => r.some((c) => /\d/.test(c)));
      if (!header.length || !rows.length || (numeric && !quotes.length)) droppedFigures += 1;
      else blocks.push({ type: "table", level: 1, sentences, table: { header, rows } });
      continue;
    }
    if (b.type === "figure") {
      const figure = toFigure(figures.shift());
      if (!figure || !plottedInQuotes(figure, quotes)) droppedFigures += 1;
      else blocks.push({ type: "figure", level: 1, sentences, figure });
      continue;
    }
    blocks.push({ type: b.type === "heading" ? "heading" : "paragraph", level: Math.min(3, Math.max(1, b.level || 1)) as 1 | 2 | 3, sentences });
  }
  return {
    summary: parsed.summary ?? "",
    blocks,
    droppedCitations,
    droppedFigures,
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
