import { dataLines, plottedInQuotes, readFigure } from "../doc/figure";
import type { DraftBlock } from "../doc/tiptap";
import { estimateTokens, type Calibration } from "../ledger/budget";
import { QuoteIndex } from "../ledger/quotes";
import type { Ledger } from "../ledger/schema";
import { serializeLedger } from "../ledger/serialize";
import { complete, type ReasoningEffort, type SavantUsage } from "../savant/client";
import { EMPTY_DRAFT } from "./empty";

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
    required: ["summary", "unused", "blocks"],
    properties: {
      summary: { type: "string", description: "One sentence telling the author what you wrote and why." },
      unused: {
        type: "array",
        items: { type: "string" },
        description:
          "Headings the document has now that the finished paper will not have at all, copied exactly. Empty unless the task asks for them.",
      },
      blocks: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["type", "level", "sentences", "data"],
          properties: {
            type: {
              type: "string",
              enum: ["heading", "paragraph", "table", "figure"],
              description: "One block per heading and one per paragraph. A table or a figure is a block of its own: its caption in \"sentences\", its content in \"data\".",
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
            data: {
              type: "string",
              description:
                "Empty for a heading or a paragraph. A table: one line per row, cells separated by \" | \", the first line being the column headings. A figure: the first line is bar, line or flow; then for a chart the lines \"x: axis title (unit)\", \"y: axis title (unit)\", \"categories: a | b | c\" and one line per series \"Series name: 1.2 | 3.4 | 5.6\" (1 to 5 series, one value per category); for a flow diagram one line per step, 2 to 9 short steps in order.",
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

/** What the Writer is told about the document it writes for, and about the other documents of the draft. */
interface Layout {
  /** Headings the target document has now, in order. */
  headings: string[];
  /** Run-in lines of the target that nothing was written for yet: "Abstract—", "Keywords:". */
  leadIns: string[];
  /** The other documents of the draft that have headings of their own. */
  elsewhere: { did: string; title: string; headings: string[]; leadIns: string[] }[];
  /** This request completes the paper, so headings nothing was written for can be named as unused. */
  final: boolean;
}

/** Headings and open run-in lines of a draft document, which is stored as text with Markdown-style heading lines. */
function outlineOf(docText: string): { headings: string[]; leadIns: string[] } {
  return {
    headings: (docText.match(/^#{1,3} .+$/gm) ?? []).map((line) => line.replace(/^#+ /, "").trim()),
    leadIns: docText.match(/^\p{L}[\p{L} ]{2,30}(?:—|:)$/gmu) ?? [],
  };
}

const quoted = (values: string[]) => values.map((v) => `"${v}"`).join(", ");

const WRITER_TASK = (instruction: string, target: string, guide = "", { headings, leadIns, elsewhere, final }: Layout = { headings: [], leadIns: [], elsewhere: [], final: false }) =>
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
      ? `\n- Headings the document has now, in order: ${quoted(headings)}. A level 1 heading that is only a stand-in ("Title", "Paper Title") is replaced by the real title when you return one as a level 1 heading. Return the title once.`
      : ""
  }${
    elsewhere.length
      ? `\n- The draft has other documents with a place of their own for part of the text: ${elsewhere
          .map((d) => `${d.did} "${d.title}" (headings: ${quoted(d.headings)}${d.leadIns.length ? `; run-in lines: ${quoted(d.leadIns)}` : ""})`)
          .join("; ")}. When the instruction asks for such a part (an abstract, say), return it once, under that heading exactly as it is written there, a run-in line as a paragraph that begins with exactly that line: the editor files it into that document. Never write it a second time under a heading of ${target}, and never write the lines of a title page (author, affiliation, course, instructor, date).`
      : ""
  }
- The reference list is built by the editor from your citations: never return a "References"
  heading or list entries.
- "unused": ${
    final && headings.length
      ? `this request completes the paper. List the headings of ${target} that the finished paper has no use for, because this kind of paper has no such section ("Participants" and "Procedure" of a template in a literature review), copied exactly. The editor removes them where nothing stands under them. Never list a heading you return text for or one that already has text; when in doubt list nothing.`
      : "return an empty list."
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
- A table or a figure is a block of its own at the place where it belongs. Its "data" is never
  empty: a block of type "table" or "figure" without data is deleted, and so is one whose data
  cannot be read. "data" is only for tables and figures: a heading or a paragraph keeps its
  text in "sentences". Follow the layout given for "data" exactly, each part on a line of its
  own. A chart, a flow diagram and a table look like this:
    bar
    x: Background sound
    y: Digits recalled (of 9)
    categories: Pink noise | Instrumental music | Speech
    Mean: 6.2 | 5.8 | 5.3

    flow
    Database search
    Full text read
    Findings compared

    Study | Participants | Main finding
    Souza et al. (2023) | 113 college students | Lyrics hindered verbal memory
- For a table or a figure, "sentences" holds the caption only, without the values. It begins with the label and number in
  the convention of the format ("TABLE I" and "Fig. 1." in an IEEE paper; "Table 1" and
  "Figure 1" elsewhere, translated when the draft is not in English), continues the numbering
  the draft already has, and carries the citations of everything shown. Table cells are short:
  words, numbers and units, no citation markers and never a source id: name a study by its
  first author and year ("Souza et al. (2023)"), as a reader of the printed paper would see it.
- Every value in a table or a chart is taken from a source. A chart is deleted unless each
  plotted number stands literally in a source cited in its caption, so cite every source the
  numbers come from and plot the numbers as the source prints them. A table that contains numbers is deleted when none of its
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
  /** Reasoning effort the author chose; each agent has its own default. */
  effort?: ReasoningEffort;
  /** Writer: the request completes the paper (it is not one part of several still to come). */
  final?: boolean;
  /** The author's own SubQ key; the server's key is used without it. */
  apiKey?: string;
  /** Aborts the request when the author stops it. */
  signal?: AbortSignal;
}

export interface DraftProposal {
  summary: string;
  blocks: DraftBlock[];
  /** Headings of the document the finished paper has no use for; removed on insert where they are still empty. */
  unused: string[];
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
  data?: string;
}

/** "Souza et al. (2023)": how a study is named in a table of the paper. */
function studyName(s: { authors: string[]; year: number | null; title: string }): string {
  const first = s.authors[0]?.split(",")[0]?.trim();
  if (!first) return s.title;
  return `${first}${s.authors.length > 1 ? " et al." : ""}${s.year ? ` (${s.year})` : ""}`;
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
      {
        ...outlineOf(target?.text ?? ""),
        elsewhere: ledger.documents
          .filter((d) => d.did !== targetDid)
          .map((d) => ({ did: d.did, title: d.title, ...outlineOf(d.text) }))
          .filter((d) => d.headings.length),
        final: Boolean(options.final),
      },
    ),
  );
  type Parsed = { summary: string; unused?: string[]; blocks: RawBlock[] };
  const ask = async () => {
    const answer = await complete({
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
    if (answer.finishReason === "length") throw new Error("The Writer's answer was cut off; ask for a shorter section.");
    return { answer, parsed: JSON.parse(answer.content) as Parsed };
  };
  const hasText = (p: Parsed) => Boolean(p.blocks?.some((b) => b.sentences?.some((x) => x.text?.trim())));
  // Seen in use: over a large project the model now and then answers with an empty draft, and the same
  // request succeeds when sent again. Where a request has no time limit, send it again here; where it
  // has one (a serverless function), a second attempt does not fit and the page asks again instead.
  const attempts = process.env.VERCEL ? 1 : 2;
  let { answer: result, parsed } = await ask();
  for (let attempt = 1; !hasText(parsed); attempt += 1) {
    console.warn(
      `[writer] empty proposal (attempt ${attempt} of ${attempts}): finish ${result.finishReason}, ${result.latencyMs} ms, usage ${JSON.stringify(result.usage)}, answer ${JSON.stringify(result.content.slice(0, 600))}`,
    );
    if (attempt >= attempts) {
      // Text that went into "data" instead of "sentences" is still text: better kept, without citations, than lost.
      if (parsed.blocks?.some((b) => (b.type === "heading" || b.type === "paragraph") && b.data?.trim())) break;
      throw new Error(EMPTY_DRAFT);
    }
    ({ answer: result, parsed } = await ask());
  }
  const index = new QuoteIndex(ledger);
  let droppedCitations = 0;
  let droppedFigures = 0;
  // A source id that slipped into a table cell is shown as the study's name.
  const named = new Map(ledger.sources.map((s) => [s.sid.toLowerCase(), studyName(s)]));
  const cell = (value: string) =>
    value
      .replace(/\s*\[\[cite:[^\]]*\]\]/g, "")
      .replace(/\(?\bs\d{3,6}\b\)?/gi, (id) => named.get(id.replace(/[()]/g, "").toLowerCase()) ?? id)
      .replace(/\s+/g, " ")
      .trim();
  const blocks: DraftBlock[] = [];
  for (const b of parsed.blocks ?? []) {
    // A heading or paragraph whose text went into "data" is still that text.
    const given = b.sentences?.some((s) => s.text?.trim()) || (b.type !== "heading" && b.type !== "paragraph") || !b.data?.trim() ? b.sentences ?? [] : [{ text: b.data.trim(), citations: [] }];
    const sentences = given.map((s) => {
      const { kept, dropped } = ground(index, s.citations);
      droppedCitations += dropped;
      return { text: s.text.replace(/\s*\[\[cite:[^\]]*\]\]/g, "").trim(), citations: kept };
    });
    const quotes = sentences.flatMap((s) => s.citations.map((c) => c.quote));
    if (b.type === "table") {
      // Lines of cells; a Markdown rule line ("|---|---|") between heading and rows is skipped.
      const lines = dataLines(String(b.data ?? ""))
        // "columns: A | B" and "row: a | b" are read like plain lines of cells.
        .map((l) => l.replace(/^(columns?|headers?|headings?|rows?)\s*\d*\s*:\s*/i, "").replace(/^\||\|$/g, ""))
        .filter((l) => l && !/^[\s|:-]+$/.test(l))
        .map((l) => l.split("|").map(cell));
      const header = lines[0] ?? [];
      const rows = lines
        .slice(1)
        .filter((r) => r.some(Boolean))
        // Every row as wide as the header.
        .map((r) => header.map((_, i) => r[i] ?? ""));
      const numeric = rows.some((r) => r.some((c) => /\d/.test(c)));
      if (!header.length || !rows.length || (numeric && !quotes.length)) {
        droppedFigures += 1;
        console.warn(`[writer] table removed (${!header.length || !rows.length ? "no rows" : "no verified citation"}): ${JSON.stringify(String(b.data ?? "").slice(0, 400))}`);
      } else blocks.push({ type: "table", level: 1, sentences, table: { header, rows } });
      continue;
    }
    if (b.type === "figure") {
      const raw = String(b.data ?? "");
      const figure = readFigure(raw);
      // The numbers of a chart come from tables and running text of the cited papers, seldom from one
      // passage short enough to quote: every plotted number has to stand somewhere in a cited source.
      const cited = new Set(b.sentences.flatMap((s) => (s.citations ?? []).map((c) => String(c.ref ?? "").match(/s\d+/i)?.[0].toLowerCase())));
      const texts = ledger.sources.filter((s) => cited.has(s.sid.toLowerCase())).map((s) => s.text);
      if (!figure || !plottedInQuotes(figure, [...quotes, ...texts])) {
        droppedFigures += 1;
        console.warn(`[writer] figure removed (${!figure ? "nothing to draw" : "values not in the cited sources"}): ${JSON.stringify(raw.slice(0, 700))}; caption ${JSON.stringify(sentences.map((x) => x.text).join(" ").slice(0, 160))}; quotes ${quotes.length}`);
      } else blocks.push({ type: "figure", level: 1, sentences, figure });
      continue;
    }
    blocks.push({ type: b.type === "heading" ? "heading" : "paragraph", level: Math.min(3, Math.max(1, b.level || 1)) as 1 | 2 | 3, sentences });
  }
  return {
    summary: parsed.summary ?? "",
    blocks,
    unused: options.final && Array.isArray(parsed.unused) ? parsed.unused.map((u) => String(u ?? "").trim()).filter(Boolean) : [],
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
    effort: options.effort ?? "high",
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
