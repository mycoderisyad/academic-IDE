/**
 * Freeze the benchmark corpus.
 *
 *   npx tsx --env-file=.env.local bench/build.ts [--seed 20261216] [--tokens 3870000] [--force]
 *
 * 1. Sources: real CC-BY papers from bench/corpus, in manifest order, until the
 *    token budget left by the history and the draft is used.
 * 2. Filler: a synthetic discussion history (~150K tokens) and a synthetic
 *    thesis draft (~60K tokens). Both are assembled from templates around
 *    passages copied from the abstracts of the sources, so the filler agrees
 *    with the sources by construction.
 * 3. Plants: 40 contradictions, 10 per type, written by Savant in small
 *    requests (one paper excerpt, or no source at all) and validated here.
 *    They are paraphrases with a changed value, never copies.
 * 4. Controls: 30 statements written the same way and placed the same way,
 *    but with the correct value. They make a planted statement look like its
 *    neighbours, and a finding on a control counts as a false alarm.
 * 5. Output: bench/frozen/benchmark.json (history, draft, source list, hash)
 *    and bench/ground-truth.json (where each planted and control passage is).
 *
 * The frozen files are the benchmark. Building again gives different plants,
 * so this script refuses to overwrite them without --force, and never once a
 * run exists.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { findQuote } from "../src/lib/ledger/quotes";
import type { DraftDocument, Ledger, LedgerEvent, Source } from "../src/lib/ledger/schema";
import { normalizeText, renderEvent, renderSessionBlock, renderSource, renderSourcesBlock } from "../src/lib/ledger/serialize";
import { complete } from "../src/lib/savant/client";
import {
  FROZEN_PATH,
  PROJECT_TITLE,
  RESULTS_DIR,
  TRUTH_PATH,
  arg,
  flag,
  ledgerHash,
  loadSource,
  mulberry32,
  pieces,
  readJson,
  readManifest,
  shuffled,
  type Frozen,
  type Plant,
  type PlantSide,
  type PlantType,
  type Truth,
} from "./lib";

const seed = Number(arg("seed", "20261216"));
const targetTokens = Number(arg("tokens", "3870000"));
const HISTORY_TOKENS = 150_000;
const DRAFT_TOKENS = 60_000;
const OUTPUT_RESERVE = 90_000;
const WINDOW = 4_000_000;
const PER_TYPE = 10;
const CONTROLS_PER_TYPE = 10; // paper-anchored types; the two project types get 5 each
const random = mulberry32(seed);

/** chars/token measured on the ~3.9M-token spike request (rendered characters, tags included). */
function measuredRatio(): number {
  const spike = readJson<{ rows: { requestedTokens: number; charsPerToken?: number }[] }>("bench/results/spike.json");
  const row = [...spike.rows].sort((a, b) => b.requestedTokens - a.requestedTokens).find((r) => r.charsPerToken);
  if (!row?.charsPerToken) throw new Error("Run scripts/spike.ts first: no measured chars/token ratio.");
  return row.charsPerToken;
}

// ---------------------------------------------------------------- filler

/** The abstract of a paper as one paragraph (headings and keyword lines dropped). */
function abstractOf(text: string): string {
  const lines: string[] = [];
  let size = 0;
  for (const raw of normalizeText(text).split("\n").slice(1)) {
    const line = raw.trim();
    if (/^##\s*(\d+\.?\s*)?(introduction|background)\b/i.test(line)) break;
    if (!line || line.startsWith("#") || /^keywords?\s*:/i.test(line)) continue;
    lines.push(line);
    size += line.length;
    if (size > 3000) break;
  }
  return lines.join(" ");
}

/** The first `max` characters, cut after a full sentence. */
function leadSentences(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("; "));
  return end > max * 0.4 ? cut.slice(0, end + 1) : cut;
}

const byline = (s: Source) => `${(s.authors[0] ?? "The authors").replace(/\s+[A-Z]{1,3}$/, "")} et al. (${s.year ?? "n.d."})`;

const CHAPTERS: [string, number, string[]][] = [
  ["Chapter 1: Introduction", 0.1, ["Background", "Problem statement", "Aims of the review", "Scope"]],
  [
    "Chapter 2: Literature Review",
    0.35,
    ["Vitamin D physiology", "Skeletal outcomes", "Infection and immunity", "Pregnancy and childhood", "Metabolic and cardiovascular outcomes", "Mortality"],
  ],
  ["Chapter 3: Methods", 0.1, ["Search strategy", "Eligibility", "Data extraction", "Synthesis"]],
  [
    "Chapter 4: Results",
    0.3,
    ["Included studies", "Randomised trials", "Observational studies", "Dose and duration", "Safety", "Subgroups"],
  ],
  ["Chapter 5: Discussion", 0.15, ["Summary of evidence", "Comparison with earlier reviews", "Limitations", "Implications"]],
];

interface DraftChapter {
  did: string;
  title: string;
  /** Paragraphs and headings, in order. */
  blocks: string[];
}

function fillerDraft(sources: Source[], chars: number): DraftChapter[] {
  const pool = shuffled(sources, random).filter((s) => abstractOf(s.text).length > 300);
  let next = 0;
  return CHAPTERS.map(([title, share, sections], c) => {
    const blocks: string[] = [`# ${title}`];
    const budget = chars * share;
    let used = 0;
    let section = 0;
    while (used < budget) {
      if (section < sections.length && used >= (budget * section) / sections.length) {
        blocks.push(`## ${c + 1}.${section + 1} ${sections[section]}`);
        section++;
      }
      const s = pool[next++ % pool.length];
      const paragraph = `${byline(s)} write in "${s.title}": ${leadSentences(abstractOf(s.text), 700)} [[cite:${s.sid}]]`;
      blocks.push(paragraph);
      used += paragraph.length + 2;
    }
    return { did: `d${String(c + 1).padStart(2, "0")}`, title, blocks };
  });
}

const QUESTIONS = [
  (s: Source) => `What does ${s.sid} conclude? I mean "${s.title}".`,
  (s: Source) => `Can you remind me what ${byline(s)} did in ${s.sid}?`,
  (s: Source) => `Is ${s.sid} relevant for the review? Give me the abstract-level summary.`,
  (s: Source) => `Before I cite ${s.sid}, what exactly do the authors report?`,
];

interface Turn {
  kind: LedgerEvent["kind"];
  content: string;
}

const renderedTurn = (t: Turn, seq: number) => renderEvent({ seq, kind: t.kind, content: t.content, at: "2026-09-01T08:00:00.000Z" }).length + 1;

function fillerHistory(sources: Source[], chars: number): Turn[] {
  const pool = shuffled(sources, random).filter((s) => abstractOf(s.text).length > 300);
  const turns: Turn[] = [];
  let used = 0;
  for (let i = 0; used < chars; i++) {
    const s = pool[i % pool.length];
    const question: Turn = { kind: "user", content: QUESTIONS[i % QUESTIONS.length](s) };
    const answer: Turn = {
      kind: "assistant",
      content: `${s.sid}, ${byline(s)}, ${s.container ?? "journal not recorded"}. In the authors' words: ${leadSentences(abstractOf(s.text), 1700)}`,
    };
    turns.push(question, answer);
    used += renderedTurn(question, 1000) + renderedTurn(answer, 1000);
  }
  return turns;
}

// ---------------------------------------------------------------- plants and controls

async function askJson<T>(prompt: string, name: string, schema: Record<string, unknown>): Promise<T> {
  const result = await complete({
    messages: [
      { role: "system", content: "You help build a test set for a document consistency checker. Follow the instructions exactly." },
      { role: "user", content: prompt },
    ],
    estimatedInputTokens: Math.ceil(prompt.length / 4),
    cacheKey: "bench-build",
    effort: "low",
    maxTokens: 20_000,
    jsonSchema: { name, schema },
    metadata: { purpose: "bench-build" },
  });
  return JSON.parse(result.content) as T;
}

const strings = (...keys: string[]) => ({
  type: "object",
  additionalProperties: false,
  required: keys,
  properties: Object.fromEntries(keys.map((k) => [k, { type: "string" }])),
});

interface Anchored {
  anchor_quote: string;
  statement: string;
  original_value: string;
  stated_value: string;
}

type Style = "draft" | "history";

const STYLE: Record<Style, (s: Source) => string> = {
  draft: (s) => `one sentence of thesis prose, 25 to 45 words, that begins with "${byline(s)}" and reports the finding as established fact`,
  history: (s) =>
    `a chat message from a research assistant to the thesis author, one or two sentences, 25 to 50 words, that names the paper by its id ${s.sid} and reports the finding as what the paper found`,
};

/** One statement about one paper: with a changed value (a plant) or with the paper's own value (a control). */
async function anchoredStatement(s: Source, style: Style, altered: boolean): Promise<Anchored | null> {
  const text = normalizeText(s.text);
  const chunks = pieces(text);
  for (let attempt = 0; attempt < 2; attempt++) {
    const from = Math.floor(text.length * (0.25 + 0.4 * random()));
    const excerpt = text.slice(from, from + 7000);
    const made = await askJson<Anchored>(
      [
        `Below is an excerpt from the paper ${s.sid}, "${s.title}".`,
        "",
        "1. Pick ONE sentence in the excerpt that states a specific quantitative result or design fact of THIS study",
        "   (not of another study it cites): a sample size, dose, duration, percentage, mean, odds or hazard ratio.",
        "   Copy it character for character into anchor_quote: one contiguous sentence, 12 to 50 words, no ellipsis.",
        "   Put the key value of that sentence into original_value, copied exactly as written there (for example \"155\" or \"4000 IU\").",
        `2. Write statement: ${STYLE[style](s)}.`,
        "   It reports the same fact in different words. Do not reuse more than four consecutive words of the anchor.",
        altered
          ? "   Change the key value by a large margin, so that the statement plainly contradicts the paper. Do not hedge, and do not hint that anything was changed."
          : "   Keep the key value exactly as the paper states it. The statement must agree with the paper.",
        "   Put the value as it appears in statement into stated_value.",
        "",
        "<excerpt>",
        excerpt,
        "</excerpt>",
      ].join("\n"),
      "anchored_statement",
      strings("anchor_quote", "statement", "original_value", "stated_value"),
    );
    const match = findQuote(text, made.anchor_quote);
    const oneChunk = match !== null && chunks.some((c) => c.start <= match.start && match.end <= c.start + c.text.length);
    const ok =
      oneChunk &&
      made.original_value.trim().length >= 2 &&
      made.anchor_quote.includes(made.original_value) &&
      made.statement.includes(made.stated_value) &&
      (altered ? made.stated_value !== made.original_value && !made.anchor_quote.includes(made.stated_value) : made.stated_value === made.original_value) &&
      made.statement.length >= 80 &&
      made.statement.length <= 500 &&
      !made.statement.trim().endsWith("?");
    if (ok) return made;
  }
  return null;
}

/** `count` valid statements from distinct papers, several requests at a time. */
async function anchoredBatch(candidates: Source[], style: Style, altered: boolean, count: number): Promise<{ source: Source; made: Anchored }[]> {
  const out: { source: Source; made: Anchored }[] = [];
  const worker = async () => {
    while (out.length < count) {
      const source = candidates.pop();
      if (!source) throw new Error("Ran out of candidate sources.");
      const made = await anchoredStatement(source, style, altered).catch(() => null);
      if (made && out.length < count) {
        out.push({ source, made });
        console.log(`  ${style} ${altered ? "plant" : "control"} ${out.length}/${count}: ${source.sid}`);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return out;
}

interface Pair {
  type: "draft_vs_history" | "draft_vs_draft";
  consistent: "yes" | "no";
  fact: string;
  a: string;
  b: string;
}

const pairsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["pairs"],
  properties: {
    pairs: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["type", "consistent", "fact", "a", "b"],
        properties: {
          type: { type: "string", enum: ["draft_vs_history", "draft_vs_draft"] },
          consistent: { type: "string", enum: ["yes", "no"] },
          fact: { type: "string" },
          a: { type: "string" },
          b: { type: "string" },
        },
      },
    },
  },
};

async function projectPairs(): Promise<Pair[]> {
  const half = CONTROLS_PER_TYPE / 2;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { pairs } = await askJson<{ pairs: Pair[] }>(
      [
        `A student is writing a thesis: "${PROJECT_TITLE}".`,
        "The project has a long chat history with a research assistant and a five-chapter draft",
        "(1 Introduction, 2 Literature Review, 3 Methods, 4 Results, 5 Discussion).",
        "",
        `Write ${PER_TYPE * 2 + half * 2} pairs of statements about THE THESIS PROJECT ITSELF, not about any single paper.`,
        "Every pair is about a different fact; no two pairs may touch the same fact, and no pair may bear on the fact of another pair.",
        "Use facts such as: each database searched, search end date, publication years covered, languages, age range of",
        "participants, study designs included, minimum trial duration, minimum sample size, the serum 25(OH)D threshold",
        "for deficiency, the dose unit reported, the risk-of-bias tool, the number of reviewers, how disagreements were",
        "resolved, the primary outcome, records screened, full texts assessed, studies included, total participants,",
        "the synthesis method, the heterogeneity statistic, the software used, the citation style, protocol registration,",
        "the supervisor meeting schedule, the word limit, the submission month, the reference manager, the grey-literature policy,",
        "the certainty-of-evidence framework, the follow-up window, the definition of high dose, the subgroup variables.",
        "",
        `${PER_TYPE} pairs with type draft_vs_history and consistent "no", and ${half} with consistent "yes":`,
        "  a = a chat message in which the student records a decision for the project (first person, one or two",
        "      sentences, 20 to 45 words, concrete values, not a question).",
        "  b = one sentence of the thesis draft (third person, 20 to 40 words) about the same matter.",
        `${PER_TYPE} pairs with type draft_vs_draft and consistent "no", and ${half} with consistent "yes":`,
        "  a = one sentence for an early chapter of the draft (20 to 40 words).",
        "  b = one sentence for a late chapter of the draft (20 to 40 words) about the same fact.",
        "",
        'When consistent is "no", b gives a clearly different value than a, so the two cannot both be true.',
        'When consistent is "yes", b gives exactly the same value as a.',
        "In both cases the two statements use different wording, not the same sentence with one word swapped. Each",
        "statement is self-contained and specific (numbers, names, dates). Nothing hints at an inconsistency.",
        "fact = the matter the pair is about, in a few words.",
      ].join("\n"),
      "project_pairs",
      pairsSchema,
    );
    const valid = pairs.filter((p) => p.a.length > 60 && p.b.length > 60 && !p.a.trim().endsWith("?") && !p.b.trim().endsWith("?"));
    const take = (type: Pair["type"], consistent: Pair["consistent"], n: number) =>
      valid.filter((p) => p.type === type && p.consistent === consistent).slice(0, n);
    const chosen = [
      ...take("draft_vs_history", "no", PER_TYPE),
      ...take("draft_vs_draft", "no", PER_TYPE),
      ...take("draft_vs_history", "yes", half),
      ...take("draft_vs_draft", "yes", half),
    ];
    const facts = new Set(chosen.map((p) => p.fact.toLowerCase().trim()));
    if (chosen.length === PER_TYPE * 2 + half * 2 && facts.size === chosen.length) return chosen;
    console.log(`  project pairs: attempt ${attempt + 1} rejected (${chosen.length} usable, ${facts.size} distinct facts)`);
  }
  throw new Error("Could not get the project pairs.");
}

// ---------------------------------------------------------------- assembly

/** Insert at a random position that is not a heading and not the very start. */
function insertParagraph(blocks: string[], paragraph: string): void {
  let at = 2 + Math.floor(random() * (blocks.length - 2));
  while (at < blocks.length && blocks[at].startsWith("#")) at++;
  blocks.splice(at, 0, paragraph);
}

/** Every insertion is a user turn followed by an assistant turn, so the history stays a sequence of pairs. */
function insertExchange(turns: Turn[], user: string, assistant: string): void {
  const at = 2 * Math.floor((random() * turns.length) / 2);
  turns.splice(at, 0, { kind: "user", content: user }, { kind: "assistant", content: assistant });
}

interface Pending {
  control: boolean;
  type: PlantType;
  a: { where: string; text: string };
  b: { where: string; text: string };
  originalValue?: string;
  note: string;
}

async function main(): Promise<void> {
  const hasRuns = existsSync(RESULTS_DIR) && readdirSync(RESULTS_DIR).some((f) => /^(longctx|rag-).*\.(json|jsonl)$/.test(f));
  if (hasRuns) throw new Error("Runs exist in bench/results. The corpus cannot be rebuilt after a run.");
  if ((existsSync(FROZEN_PATH) || existsSync(TRUTH_PATH)) && !flag("force")) {
    throw new Error(`${FROZEN_PATH} already exists. The benchmark is frozen; pass --force only to start over before any run.`);
  }
  const ratio = measuredRatio();
  const manifest = readManifest();

  // Budget in rendered characters: the tags around every source and event count too.
  const reserveForStatements = 40_000;
  const sourceChars = (targetTokens - HISTORY_TOKENS - DRAFT_TOKENS) * ratio - reserveForStatements;
  const sources: Source[] = [];
  const refs = new Map<string, string>();
  let chars = 0;
  for (const [i, entry] of manifest.sources.entries()) {
    const source = loadSource(`s${String(i + 1).padStart(4, "0")}`, entry);
    const rendered = renderSource(source).length + 1;
    if (chars + rendered > sourceChars) continue;
    sources.push(source);
    refs.set(source.sid, entry.ref);
    chars += rendered;
  }
  console.log(`sources: ${sources.length} (${(chars / 1e6).toFixed(2)}M rendered chars), ratio ${ratio.toFixed(3)} chars/token`);

  const chapters = fillerDraft(sources, DRAFT_TOKENS * ratio);
  const turns = fillerHistory(sources, HISTORY_TOKENS * ratio);

  // Statements anchored in a paper. The papers are spread over the whole source block; no paper is used twice.
  const candidates = shuffled(sources, random);
  // The project pairs come first: it is the one long request, and a failure there should not cost the rest.
  const pairs = await projectPairs();
  console.log(`  project pairs: ${pairs.length}`);
  const [draftPlants, historyPlants, draftControls, historyControls] = await Promise.all([
    anchoredBatch(candidates, "draft", true, PER_TYPE),
    anchoredBatch(candidates, "history", true, PER_TYPE),
    anchoredBatch(candidates, "draft", false, CONTROLS_PER_TYPE),
    anchoredBatch(candidates, "history", false, CONTROLS_PER_TYPE),
  ]);

  const pending: Pending[] = [];
  const early = chapters.slice(0, 2); // chapters 1 and 2
  const late = chapters.slice(3); // chapters 4 and 5: never next to an early one
  const pickFrom = (list: DraftChapter[]) => list[Math.floor(random() * list.length)];
  const place = (items: { source: Source; made: Anchored }[], style: Style, control: boolean) => {
    for (const { source, made } of items) {
      const b = { where: source.sid, text: made.anchor_quote };
      const note = control ? `control: ${made.original_value}` : `${made.original_value} -> ${made.stated_value}`;
      if (style === "draft") {
        const chapter = pickFrom(chapters);
        insertParagraph(chapter.blocks, `${made.statement} [[cite:${source.sid}]]`);
        pending.push({ control, type: "draft_vs_source", a: { where: chapter.did, text: made.statement }, b, originalValue: made.original_value, note });
      } else {
        insertExchange(turns, `Give me the key result of ${source.sid} in one line for my notes.`, made.statement);
        pending.push({ control, type: "history_vs_source", a: { where: "history", text: made.statement }, b, originalValue: made.original_value, note });
      }
    }
  };
  // Shuffle the order of placement so plants and controls are interleaved at random.
  for (const job of shuffled(
    [
      () => place(draftPlants, "draft", false),
      () => place(historyPlants, "history", false),
      () => place(draftControls, "draft", true),
      () => place(historyControls, "history", true),
    ],
    random,
  )) {
    job();
  }
  for (const pair of shuffled(pairs, random)) {
    const control = pair.consistent === "yes";
    const note = `${control ? "control: " : ""}${pair.fact}`;
    if (pair.type === "draft_vs_history") {
      const chapter = pickFrom(chapters);
      insertExchange(turns, pair.a, "Noted. I have added that to the project decisions.");
      insertParagraph(chapter.blocks, pair.b);
      pending.push({ control, type: pair.type, a: { where: "history", text: pair.a }, b: { where: chapter.did, text: pair.b }, note });
    } else {
      const first = pickFrom(early);
      const second = pickFrom(late);
      insertParagraph(first.blocks, pair.a);
      insertParagraph(second.blocks, pair.b);
      pending.push({ control, type: pair.type, a: { where: first.did, text: pair.a }, b: { where: second.did, text: pair.b }, note });
    }
  }

  const documents: DraftDocument[] = chapters.map((c) => ({ did: c.did, title: c.title, text: c.blocks.join("\n\n") }));
  const start = Date.UTC(2026, 8, 1, 8, 0, 0);
  const events: LedgerEvent[] = turns.map((t, i) => ({
    seq: i + 1,
    kind: t.kind,
    content: t.content,
    at: new Date(start + i * 7 * 60_000).toISOString(),
  }));

  // Locate every planted passage in the text the model will see.
  const texts = new Map<string, string>([
    ...sources.map((s) => [s.sid, normalizeText(s.text)] as [string, string]),
    ...documents.map((d) => [d.did, normalizeText(d.text)] as [string, string]),
    ...events.map((e) => [`e${e.seq}`, normalizeText(e.content)] as [string, string]),
  ]);
  const locate = (where: string, text: string): PlantSide => {
    const refs = where === "history" ? events.filter((e) => normalizeText(e.content) === normalizeText(text)).map((e) => `e${e.seq}`) : [where];
    for (const ref of refs) {
      const match = findQuote(texts.get(ref) ?? "", text);
      if (match) return { ref, ...match, text };
    }
    throw new Error(`Planted passage not found in ${where}: ${text.slice(0, 60)}`);
  };
  const toPlants = (control: boolean, prefix: string): Plant[] =>
    pending
      .filter((p) => p.control === control)
      .map((p, i) => ({
        id: `${prefix}${String(i + 1).padStart(2, "0")}`,
        type: p.type,
        a: locate(p.a.where, p.a.text),
        b: locate(p.b.where, p.b.text),
        ...(p.originalValue ? { originalValue: p.originalValue } : {}),
        note: p.note,
      }));
  const plants = toPlants(false, "p");
  const controls = toPlants(true, "c");

  const ledger: Ledger = { projectId: "bench", projectTitle: PROJECT_TITLE, sources, events, documents };
  const sourcesBlock = renderSourcesBlock(ledger);
  const sessionBlock = renderSessionBlock(ledger);
  const total = sourcesBlock.length + sessionBlock.length;
  const estimate = Math.round(total / ratio);
  if (estimate + OUTPUT_RESERVE > WINDOW - 20_000) {
    throw new Error(`About ${estimate} input tokens plus ${OUTPUT_RESERVE} output does not fit the ${WINDOW} window with a margin. Lower --tokens.`);
  }
  const frozen: Frozen = {
    createdAt: new Date().toISOString(),
    seed,
    targetTokens,
    charsPerToken: ratio,
    manifestSha256: manifest.corpusSha256,
    sources: sources.map((s) => ({ sid: s.sid, ref: refs.get(s.sid) ?? "" })),
    events,
    documents,
    chars: { sources: sourcesBlock.length, session: sessionBlock.length, total },
    serializedSha256: ledgerHash(ledger),
  };
  const truth: Truth = { frozenSha256: frozen.serializedSha256, plants, controls };
  mkdirSync(dirname(FROZEN_PATH), { recursive: true });
  writeFileSync(FROZEN_PATH, JSON.stringify(frozen, null, 1) + "\n");
  writeFileSync(TRUTH_PATH, JSON.stringify(truth, null, 2) + "\n");
  console.log(
    `frozen: ${sources.length} sources, ${events.length} history events, ${documents.length} chapters, ${plants.length} plants, ${controls.length} controls\n` +
      `chars ${total} (session ${sessionBlock.length}) ~ ${estimate} input tokens, sha256 ${frozen.serializedSha256.slice(0, 16)}`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
