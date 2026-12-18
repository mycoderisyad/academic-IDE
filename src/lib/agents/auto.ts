import type OpenAI from "openai";
import { addSource, loadLedger, type AuthorQuestion, type Db, type NewSource, type ProjectRow } from "../db";
import { estimateTokens, planBudget } from "../ledger/budget";
import { serializeLedger, sha256 } from "../ledger/serialize";
import { projectCalibration } from "../project";
import { stream, type ReasoningEffort, type SavantMessage, type SavantUsage, type ToolCall } from "../savant/client";
import type { ServiceKeys } from "../savant/key";
import { firecrawlKey, firecrawlSearch } from "../sources/firecrawl";
import { extractMetadata, readLink } from "../sources/ingest";
import { sciteKey, sciteRelated, sciteStatements, sciteTallies, type ScitePaper, type Tally } from "../sources/scite";
import { openAlex } from "../sources/openalex";
import type { SourceCandidate } from "../sources/types";
import { proposeDraft, proposeSupport } from "./actions";
import { QUESTIONS_HEAD } from "./questions";

/**
 * Savant as one agent. The author writes what they want in plain words and
 * the model decides what the request needs: an answer, a search for sources,
 * a draft, evidence for a sentence, or several of these in a row. Each step
 * is a function call; the loop runs it and sends the outcome back until the
 * model answers in text.
 *
 *  - auto: every tool, so Savant can find sources, add them and write.
 *  - plan: read-only. Savant may search, then proposes a plan and waits.
 */

export type AgentMode = "auto" | "plan";

export type AgentEvent =
  | { type: "reasoning"; text: string }
  | { type: "content"; text: string }
  /** A draft the author can insert or discard. */
  | { type: "draft"; proposal: Awaited<ReturnType<typeof proposeDraft>>; docTitle: string }
  /** Evidence found, or not found, for one sentence. */
  | { type: "support"; result: Awaited<ReturnType<typeof proposeSupport>> }
  /** Savant added a source. */
  | { type: "sources"; sid: string; title: string }
  /** Savant needs the author to decide something before it goes on; the turn ends here. */
  | { type: "questions"; questions: AuthorQuestion[] }
  /** The time one request may take is nearly used up; the turn goes on in the next request. */
  | { type: "paused" }
  /** The Writer has to run in a request of its own; the turn ends here. */
  | { type: "handoff"; handoff: WriterHandoff[] }
  | { type: "done"; usage: SavantUsage | null; latencyMs: number; chars: number };

/** What the Writer is asked to write when it runs in its own request. */
export interface WriterHandoff {
  instruction: string;
  did: string;
}

/** Requests to the model in one turn; each can carry several function calls. */
const MAX_ROUNDS = 30;
const MAX_SEARCHES = 12;
// Every source is read in full on every request. The window holds about four million tokens,
// which is room for the literature of a whole paper, so one turn may collect that much.
const MAX_ADDED = 20;
const MAX_PAGES = 4;
/** Characters of a page handed to the model by read_page. */
const PAGE_CHARS = 40_000;
const MAX_QUESTIONS = 4;

type Tool = OpenAI.Chat.Completions.ChatCompletionTool;

const tool = (name: string, description: string, properties: Record<string, { type: string; description: string }>): Tool => ({
  type: "function",
  function: {
    name,
    description,
    strict: true,
    parameters: { type: "object", additionalProperties: false, required: Object.keys(properties), properties },
  },
});

const SEARCH = tool(
  "search_papers",
  "Search the scholarly literature (OpenAlex, every field) for open-access works. Returns titles, authors, year, venue, abstract, how later papers cite the work (supporting, contradicting, mentioning; from Scite, when known) and an id for add_source. Search in English for the widest coverage; try another wording when the results miss the topic.",
  { query: { type: "string", description: "Keywords or a short phrase, e.g. \"seawater major ion composition residence time\"." } },
);

const ADD = tool(
  "add_source",
  "Fetch the full text of one work and add it to the project as a source. Afterwards its complete text is in the sources block and can be quoted and cited by its new id.",
  {
    ref: {
      type: "string",
      description: "An id returned by search_papers (W4389569454), a DOI, or the URL of an article page or PDF.",
    },
  },
);

const WRITE = tool(
  "write_draft",
  "Have the Writer produce text for a draft document. Every factual sentence is tied to a verbatim passage of a source and checked; the author receives the text as a proposal to insert with one click. Use this for any text meant for the draft instead of writing it in your reply.",
  {
    instruction: {
      type: "string",
      description: "What to write, in full: which sections, how long, what to cover, and decisions the author made. The Writer sees the whole project but not your reasoning.",
    },
    document: { type: "string", description: "Id of the draft document to write for, e.g. d01." },
  },
);

const EVIDENCE = tool(
  "find_evidence",
  "Check one sentence against all sources in the project. Returns the supporting source and verbatim passage, or reports that nothing supports it.",
  { claim: { type: "string", description: "The sentence to find evidence for, as it stands in the draft." } },
);

const WEB = tool(
  "search_web",
  "Search the whole web. Use it for what a catalogue of papers does not hold (reports, agencies, institutional and educational pages) or when search_papers misses the topic. Prefer scholarly works when both exist. A result's URL can be given to add_source.",
  { query: { type: "string", description: "The search query." } },
);

const STATEMENTS = tool(
  "search_statements",
  "Search Scite's citation statements: the sentences in which papers cite other papers, classified as supporting, contrasting or mentioning. Use it to find out what the literature says about a specific claim, who disputes a finding, and which works are retracted or corrected, which a search by topic does not show. Returns papers with their DOI, citation tallies, editorial notices and the matching statements. A statement shown here is not a source of the project: to cite a paper, add it with add_source and its DOI (only open-access works can be read).",
  {
    claim: { type: "string", description: "The claim or finding to look up, as a short phrase, e.g. \"music with lyrics impairs reading comprehension\"." },
    stance: { type: "string", description: "\"supporting\", \"contrasting\" or \"any\"." },
  },
);

const RELATED = tool(
  "related_papers",
  "Papers Scite recommends next to a given one. Use it on the best sources of the project to widen the literature beyond keyword search. Returns DOIs for add_source.",
  { doi: { type: "string", description: "DOI of a paper, e.g. of a source already in the project." } },
);

const READ = tool(
  "read_page",
  "Read a web page without adding it to the project: a journal's author guidelines, a call for papers, a formatting template. Use it for rules the text must follow, not for evidence; what you read here cannot be cited. Returns the text of the page.",
  { url: { type: "string", description: "The address of the page." } },
);

const ASK: Tool = {
  type: "function",
  function: {
    name: "ask_author",
    description:
      "Ask the author to decide something before you start a large piece of work. The author sees each question with your options as buttons and can also type an own answer. Calling this ends your turn; you continue when the answer arrives. Ask everything you need in one call.",
    strict: true,
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["questions"],
      properties: {
        questions: {
          type: "array",
          description: `One to ${MAX_QUESTIONS} questions, each about one decision that changes the result.`,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["question", "options"],
            properties: {
              question: { type: "string", description: "The question, short, in the author's language." },
              options: {
                type: "array",
                items: { type: "string" },
                description: "Two to four concrete answers, specific to this topic. Put the one you recommend first and end it with \"(recommended)\" in the author's language.",
              },
            },
          },
        },
      },
    },
  },
};

/** search_web needs a Firecrawl key, so it is offered only when there is one. */
const toolsFor = (mode: AgentMode, web: boolean): Tool[] =>
  mode === "plan" ? [ASK, SEARCH, ...(web ? [WEB] : []), READ] : [ASK, SEARCH, ...(web ? [WEB] : []), READ, ADD, WRITE, EVIDENCE];

const COMMON = `
You are Savant, the author's research partner in this writing workspace. Reply to the latest user
message in the history. The author writes freely: a question, a request to write, a request to find
literature, a plan to make. Work out which it is and act on it; never tell the author to switch to
another tab or tool.

- Answer in the language the author writes in. Be direct and short. A message that starts with
  "[plan approved]" comes from a button: carry out the plan you proposed, in the language of the
  author's own messages.
- Your reply is shown as Markdown. Use short paragraphs and lists; a table only when it compares
  several works.
- Cite project sources by id, e.g. (s0012), and quote verbatim when a fact matters.
- Never invent a source, an id, a quote, a DOI or a search result. Only works returned by
  search_papers or already in the sources block exist for you.
- Never invent the author's own data, experiments, participants or results. A paper the author
  has no data for is a review of the literature. If the author wants a paper that reports own
  research, the data and results must come from the author.

Short requests. The author often writes one line ("write a journal article about X"). Before a
large piece of work (a whole paper, a chapter, a literature base for a new topic), check what
is still open and would change the result:
  - the kind of paper: a literature review, original research with the author's own data, or a
    proposal without results yet;
  - the angle or research question, when the topic allows several;
  - the language, the target journal or format, and the length.
What the history, the template of the document or the draft already settles is not open. When
something is open, call ask_author once: at most ${MAX_QUESTIONS} questions, each with two to four concrete
options that fit this topic (real candidate angles, not "option A"), your recommendation first.
Write questions and options for the author: plain words, no ids such as d01 or s0003. Say in one
sentence before the questions why you ask. After the author has answered, do not ask again:
decide the rest yourself and say in one line what you assumed. A small or precise request (a question, a paragraph, one section with a clear
brief) is done without asking.
- When the author names a journal or a conference, find its author guidelines (search_web when
  you have it, then read_page) and follow them: structure, length, abstract, reference style.
`.trim();

const AUTO = `
${COMMON}

What you can do yourself:
- Questions and discussion: answer from the project material.
- Sources: search_papers finds open-access literature, add_source puts the full text of a work in
  the project. When the author asks you to find sources, or asks for text on a topic the project has
  no sources for, search and add the most relevant works yourself. Some publishers refuse the
  download: when add_source fails, try another work. General knowledge is not a source.
- How many sources: every source is read in full on every request, and the context window holds
  about four million tokens, so breadth costs nothing. One section needs three to five good
  works. A whole paper needs the literature a reviewer expects: aim for twelve to twenty works
  (at most ${MAX_ADDED} per turn) that together cover the background, the main findings, the methods,
  results that disagree, and recent work. Count what the project already has. Call add_source
  for several works in one step.
- Searching: you have ${MAX_SEARCHES} searches per turn (all search tools together). Use a
  different query for each part of the topic instead of rewording one. An everyday question
  seldom has a paper with that title: look for reviews of the science behind it.
- Writing: when the author wants text in the draft, call write_draft. Do not paste draft prose into
  your reply. If the topic has no sources yet, add sources first, then write.
- A whole paper is written with one write_draft call whose instruction is a complete brief: the
  kind of paper and its working title, what each section must cover and argue, the length (a
  journal article runs to 4,000 to 6,000 words unless the author or the journal says otherwise),
  the language, the journal's rules you found, and the tables and figures you expect (for
  example a table that summarises the reviewed studies, a chart of values the sources report,
  a flow diagram of the method or the selection of the literature). The Writer draws them from
  the sources. A thesis or book is written one chapter per call.
- A paper, however short, carries at least one table and at least one figure unless the author
  said not to: readers and reviewers expect them. A flow diagram of the method needs no numbers
  and always fits; add a chart when sources report values that can be compared. Name each one in
  the brief: its number, its caption, what it shows and which section it belongs to.
- Which document: a draft made from a template can have several documents (a title page, an
  abstract, the body of the paper, or one per chapter). Give write_draft the document whose
  headings the text belongs under. The body of a paper goes into the document that holds its
  sections, never into the title page or the abstract document, also when one of those is
  open. Title, abstract and keywords are written in the same call as the body: the editor
  files them into their own documents, so never spend a call on them alone.
- One sentence that needs a citation: find_evidence.

After your tool calls, close with two or three sentences: what you did, what was not possible, and
what the author should do next (for a draft: review the proposal and press Insert).
`.trim();

const PLAN = `
${COMMON}

PLAN MODE: do not change the project. You cannot add sources or write into the draft in this mode,
and you must not write draft prose in your reply.

When a decision the plan depends on is open, call ask_author first and plan after the answer.

Produce a plan the author can approve or correct:
1. The question or goal as you understand it, and what you assumed.
2. The sources: what the project already has, and what is missing. Use search_papers to list real
   candidate works, each with its id, authors, year and why it is needed.
3. The steps you will take in order once the plan is approved: which works you will add, which
   sections you will write and into which document, with the length of each and the tables and
   figures you expect.
Keep it compact. End by asking the author to approve the plan or change it.
`.trim();

/** Where one request may only run a few minutes, a whole paper does not fit in one call of the Writer. */
const PARTS = `
THE WRITER WORKS IN PARTS HERE: one call of the Writer may take about four minutes, which is not
enough for a whole paper. For anything longer than about 700 words, call write_draft several
times in the same step, in the order of the paper, each call for about 400 to 700 words: one main
section per call (title, abstract and keywords go with the introduction; conclusion and
acknowledgment go together). A section with a large table is a call of its own with less prose,
and a table has at most eight rows. Each instruction is a
complete brief for its part: the working title and aim of the whole paper, exactly which sections
this call writes and what each must cover, their length, the language and the journal's rules,
which tables and figures belong to this part with their numbers (number them across the whole
paper), and what the other parts cover so that nothing is repeated. The calls run one after the
other and each gives the author a proposal to insert; a later part can read the earlier ones in
the history. Your turn ends with these calls.
`.trim();

function task(mode: AgentMode, active: { did: string; title: string } | null, parts = false): string {
  const open = active ? `\n\nThe document open in the editor is ${active.did} ("${active.title}"); write there unless the author names another or the text belongs in another document.` : "";
  return (mode === "plan" ? PLAN : AUTO + (parts ? `\n\n${PARTS}` : "")) + open;
}

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max).trimEnd()}…` : value);

function describe(c: SourceCandidate, tally?: Tally): string {
  // Scite: how later papers cite this one. Contradicting citations are worth a look before relying on a work.
  const cited = tally && tally.supporting + tally.contradicting + tally.mentioning > 0
    ? `cited: ${tally.supporting} supporting, ${tally.contradicting} contradicting, ${tally.mentioning} mentioning`
    : "";
  const head = [c.ref, c.title, c.authors.slice(0, 4).join("; ") + (c.authors.length > 4 ? " et al." : ""), c.year ?? "n.d.", c.container ?? "", c.doi ? `doi:${c.doi}` : "", c.license ?? "", cited];
  return `${head.filter(Boolean).join(" | ")}${c.abstract ? `\n  Abstract: ${clip(c.abstract, 500)}` : ""}`;
}

function describeScite(p: ScitePaper): string {
  const cited = p.tally ? `cited: ${p.tally.supporting} supporting, ${p.tally.contradicting} contradicting, ${p.tally.mentioning} mentioning` : "";
  const head = [`doi:${p.doi}`, p.title, p.authors.slice(0, 4).join("; ") + (p.authors.length > 4 ? " et al." : ""), p.year ?? "n.d.", p.journal ?? "", p.openAccess ? "open access" : "not open access", cited];
  // A retracted or corrected work must not carry an argument.
  const notices = p.notices.length ? `\n  EDITORIAL NOTICE: ${p.notices.join(", ")}. Do not rely on this work without saying so.` : "";
  const said = p.statements.slice(0, 3).map((s) => `\n  ${s.type}${s.section ? ` (${s.section})` : ""}: "${clip(s.snippet, 400)}"`).join("");
  return `${head.filter(Boolean).join(" | ")}${notices}${said}`;
}

export interface AgentRun {
  db: Db;
  project: ProjectRow;
  mode: AgentMode;
  /** The chapter the editor has open; the default target of write_draft. */
  activeDid?: string;
  session?: number;
  apiKey?: string;
  /** Optional keys: Firecrawl reads pages that refuse a plain download, Scite adds citation tallies. */
  keys?: ServiceKeys;
  signal?: AbortSignal;
  /**
   * When the host ends a request after a fixed time (a serverless function): the moment, in ms since
   * the epoch, after which nothing new starts. The turn then pauses and the next request continues it.
   */
  deadline?: number;
  /** Do not run the Writer inside this request; end the turn and report what it has to write. */
  handoff?: boolean;
  /** Reasoning effort the author chose, for Savant and for the agents it calls. */
  effort?: ReasoningEffort;
}

export async function* runAgent(run: AgentRun): AsyncGenerator<AgentEvent> {
  const { db, project, mode } = run;
  const calibration = projectCalibration(project);
  const started = Date.now();
  const found = new Map<string, SourceCandidate>();
  const webKey = firecrawlKey(run.keys?.firecrawl);
  // A paid Scite plan (the author's choice in the key dialog, or SCITE_PLAN=paid for the server's key) adds two tools.
  const scite = run.keys?.scitePaid || (!run.keys?.scite && process.env.SCITE_PLAN?.trim().toLowerCase() === "paid") ? sciteKey(run.keys?.scite) : "";
  const tools = [...toolsFor(mode, Boolean(webKey)), ...(scite ? [STATEMENTS, RELATED] : [])];
  const agentRun = { ...run, tab: "chat" as const };
  const exchange: SavantMessage[] = [];
  let added = 0;
  let searches = 0;
  let pages = 0;
  let asked: AuthorQuestion[] | null = null;
  const handed: WriterHandoff[] = [];
  const late = () => run.deadline !== undefined && Date.now() > run.deadline;
  let usage: SavantUsage | null = null;
  let firstChars = 0;

  let ledger = await loadLedger(db, project.id);
  const serialize = () => {
    const doc = ledger.documents.find((d) => d.did === run.activeDid) ?? ledger.documents[0] ?? null;
    return serializeLedger(ledger, task(mode, doc, run.handoff));
  };
  let serialized = serialize();

  /** Run one function call. Returns what the model is told, and what the author is shown. */
  async function* execute(call: ToolCall): AsyncGenerator<AgentEvent, { result: string; step: string; changed?: boolean }> {
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
    } catch {
      return { result: "Error: the arguments were not valid JSON.", step: "" };
    }

    if (call.function.name === "ask_author") {
      const questions = (Array.isArray(args.questions) ? args.questions : [])
        .map((q) => {
          const one = (q ?? {}) as { question?: unknown; options?: unknown };
          return {
            question: String(one.question ?? "").trim(),
            options: (Array.isArray(one.options) ? one.options : []).map((o) => String(o ?? "").trim()).filter(Boolean).slice(0, 4),
          };
        })
        .filter((q) => q.question)
        .slice(0, MAX_QUESTIONS);
      if (!questions.length) return { result: "Error: no question was given.", step: "" };
      asked = questions;
      return { result: "The author sees the questions now. Your turn ends here.", step: "" };
    }

    if (call.function.name === "read_page") {
      const url = String(args.url ?? "").trim();
      if (!/^https?:\/\//i.test(url)) return { result: "Error: give the full address of the page, starting with https://.", step: "" };
      if (pages >= MAX_PAGES) return { result: `Not read: the limit of ${MAX_PAGES} pages per turn is reached.`, step: "" };
      pages += 1;
      const page = await readLink(url, run.keys?.firecrawl);
      return {
        result: `Text of ${page.url ?? url} (not a source of the project; do not cite it):\n\n${clip(page.text, PAGE_CHARS)}`,
        step: `Read ${clip(page.url ?? url, 90)}.`,
      };
    }

    if (call.function.name === "search_papers") {
      const query = String(args.query ?? "").trim();
      if (searches >= MAX_SEARCHES) {
        return { result: `Not searched: the limit of ${MAX_SEARCHES} searches per turn is reached. Work with the results you have.`, step: "" };
      }
      searches += 1;
      const page = await openAlex.search(query, { pageSize: 15 });
      for (const c of page.candidates) found.set(c.ref, c);
      const tallies = await sciteTallies(page.candidates.map((c) => c.doi ?? ""), run.keys?.scite);
      const list = page.candidates.map((c) => describe(c, tallies.get(c.doi?.toLowerCase() ?? ""))).join("\n\n");
      return {
        result: page.candidates.length
          ? `${page.total} open-access works match; the first ${page.candidates.length}:\n\n${list}`
          : "No open-access work matches. Try other keywords.",
        step: `Searched the literature for “${query}”: ${page.candidates.length} open-access works.`,
      };
    }

    if (call.function.name === "search_statements" && scite) {
      const claim = String(args.claim ?? "").trim();
      const stance = args.stance === "supporting" || args.stance === "contrasting" ? args.stance : "any";
      if (searches >= MAX_SEARCHES) {
        return { result: `Not searched: the limit of ${MAX_SEARCHES} searches per turn is reached. Work with the results you have.`, step: "" };
      }
      searches += 1;
      const page = await sciteStatements(claim, scite, stance);
      return {
        result: page.papers.length
          ? `${page.total} papers match; the first ${page.papers.length}:\n\n${page.papers.map(describeScite).join("\n\n")}`
          : "No citation statement matches. Try a shorter wording of the claim.",
        step: `Searched Scite for ${stance === "any" ? "" : `${stance} `}statements on “${clip(claim, 80)}”: ${page.papers.length} papers.`,
      };
    }

    if (call.function.name === "related_papers" && scite) {
      const doi = String(args.doi ?? "").trim().replace(/^https?:\/\/doi\.org\//i, "");
      if (!/^10\.\d{4,9}\//.test(doi)) return { result: "Error: give a DOI, e.g. 10.1234/abcd.", step: "" };
      if (searches >= MAX_SEARCHES) {
        return { result: `Not searched: the limit of ${MAX_SEARCHES} searches per turn is reached. Work with the results you have.`, step: "" };
      }
      searches += 1;
      const papers = await sciteRelated(doi, scite);
      return {
        result: papers.length ? papers.slice(0, 12).map(describeScite).join("\n\n") : "Scite has no related papers for this DOI.",
        step: `Asked Scite for papers related to ${doi}: ${papers.length} found.`,
      };
    }

    if (call.function.name === "search_web" && webKey) {
      const query = String(args.query ?? "").trim();
      if (searches >= MAX_SEARCHES) {
        return { result: `Not searched: the limit of ${MAX_SEARCHES} searches per turn is reached. Work with the results you have.`, step: "" };
      }
      searches += 1;
      const results = await firecrawlSearch(query, webKey);
      return {
        result: results.length
          ? results.map((r) => `${r.url} | ${r.title}\n  ${clip(r.description, 300)}`).join("\n\n")
          : "The web search returned nothing. Try other words.",
        step: `Searched the web for “${query}”: ${results.length} pages.`,
      };
    }

    if (call.function.name === "add_source" && mode === "auto") {
      const ref = String(args.ref ?? "").trim();
      if (added >= MAX_ADDED) return { result: `Not added: the limit of ${MAX_ADDED} new sources per turn is reached.`, step: "" };
      let source: NewSource | null;
      if (/^https?:\/\//i.test(ref) && !/doi\.org\//i.test(ref)) {
        const extracted = await readLink(ref, run.keys?.firecrawl);
        source = { kind: "link", ...(await extractMetadata(extracted, run.apiKey)), url: extracted.url, license: null, text: extracted.text };
      } else {
        const candidate = found.get(ref.toUpperCase()) ?? (await openAlex.lookup(ref));
        if (!candidate) return { result: `Not added: "${ref}" is not a work OpenAlex knows. Use an id from search_papers.`, step: "" };
        source = await openAlex.fetch(candidate, run.keys?.firecrawl);
        if (!source) {
          return {
            result: `Not added: the full text of "${candidate.title}" could not be read (the publisher refused the download, or the page holds no article text). Try another work.`,
            step: `Could not read the full text of “${clip(candidate.title, 80)}”.`,
          };
        }
      }
      const known = ledger.sources.find(
        (s) => (source.doi && s.doi?.toLowerCase() === source.doi.toLowerCase()) || (source.url && s.url === source.url),
      );
      if (known) return { result: `Already in the project as ${known.sid}.`, step: "" };
      if (!planBudget(serialized.chars.total + source.text.length, calibration).fits) {
        return { result: `Not added: "${source.title}" is too long for the space left in the context window.`, step: "" };
      }
      const saved = await addSource(db, project.id, source, sha256(source.text));
      added += 1;
      yield { type: "sources", sid: saved.sid, title: saved.title };
      return {
        result: `Added as ${saved.sid}: "${saved.title}" (${saved.text.length.toLocaleString("en-US")} characters). Its full text is in the sources block from now on.`,
        step: `Added source ${saved.sid}: ${clip(saved.title, 90)}.`,
        changed: true,
      };
    }

    if (call.function.name === "write_draft" && mode === "auto") {
      const wanted = String(args.document ?? "").trim();
      const doc = ledger.documents.find((d) => d.did === wanted) ?? ledger.documents.find((d) => d.did === run.activeDid) ?? ledger.documents[0];
      if (!doc) return { result: "Not written: the project has no draft document.", step: "" };
      if (run.handoff) {
        handed.push({ instruction: String(args.instruction ?? ""), did: doc.did });
        return {
          result: "The Writer writes it next, in a request of its own. Your turn ends with this step.",
          step: `Handed ${handed.length > 1 ? `part ${handed.length} of ` : ""}“${doc.title}” to the Writer.`,
        };
      }
      const proposal = await proposeDraft(agentRun, String(args.instruction ?? ""), doc.did, true);
      yield { type: "draft", proposal, docTitle: doc.title };
      const cited = proposal.blocks.reduce((n, b) => n + b.sentences.reduce((m, s) => m + s.citations.length, 0), 0);
      const count = (type: string) => proposal.blocks.filter((b) => b.type === type).length;
      const words = proposal.blocks.reduce((n, b) => n + b.sentences.reduce((m, s) => m + s.text.split(/\s+/).filter(Boolean).length, 0), 0);
      const shown = [count("table") && `${count("table")} table${count("table") === 1 ? "" : "s"}`, count("figure") && `${count("figure")} figure${count("figure") === 1 ? "" : "s"}`].filter(Boolean).join(", ");
      return {
        result: `The author now has the proposal for ${doc.did} ("${doc.title}") with an Insert button: about ${words} words, ${count("table")} tables, ${count("figure")} figures, ${cited} verified citations, ${proposal.droppedCitations} citations removed because the passage was not found, ${proposal.droppedFigures} tables or figures removed because they were empty or their values do not stand in the sources their caption cites (tell the author plainly how many are missing; do not say they were added). It is recorded in the history. Writer's summary: ${proposal.summary}`,
        step: `Wrote a proposal for “${doc.title}” (${cited} verified citations${shown ? `, ${shown}` : ""}).`,
        changed: true,
      };
    }

    if (call.function.name === "find_evidence" && mode === "auto") {
      const result = await proposeSupport(agentRun, String(args.claim ?? "").trim());
      yield { type: "support", result };
      return {
        result: result.supported
          ? `Supported by ${result.citations.map((c) => `${c.sid} ("${c.quote}")`).join("; ")}. ${result.note}`
          : `No source in the project supports the sentence. ${result.note}`,
        step: result.supported ? "Found evidence for the sentence." : "No source supports the sentence.",
        changed: true,
      };
    }

    return { result: `Error: the tool "${call.function.name}" is not available in ${mode} mode.`, step: "" };
  }

  // What the author sees is one running text: Savant's words with a line per step in between.
  let tail = "";
  const say = (text: string): AgentEvent => {
    tail = (tail + text).slice(-2);
    return { type: "content", text };
  };
  const gap = () => (!tail || tail === "\n\n" ? "" : tail.endsWith("\n") ? "\n" : "\n\n");

  const pause = function* (): Generator<AgentEvent> {
    yield say(`${gap()}(The time for one request is used up. Savant continues in the next one.)`);
    yield { type: "paused" };
  };

  for (let round = 0; ; round += 1) {
    if (round > 0 && late()) {
      yield* pause();
      break;
    }
    const last = round >= MAX_ROUNDS - 1;
    const chars = serialized.chars.total + exchange.reduce((n, m) => n + JSON.stringify(m).length, 0);
    firstChars ||= chars;
    let calls: ToolCall[] = [];
    let content = "";
    for await (const event of stream({
      messages: [...serialized.messages, ...exchange],
      estimatedInputTokens: estimateTokens(chars, calibration),
      cacheKey: `project-${project.id}`,
      effort: run.effort ?? "low",
      maxTokens: 60_000,
      tools,
      toolChoice: last ? "none" : "auto",
      metadata: { agent: "savant", mode },
      signal: run.signal,
      apiKey: run.apiKey,
    })) {
      if (event.type === "done") {
        // Only the first request reads the ledger alone, so only it calibrates characters per token.
        usage ??= event.result.usage;
        calls = event.result.toolCalls as ToolCall[];
        content = event.result.content;
      } else if (event.type === "content") {
        if (!content && gap()) yield say(gap());
        content += event.text;
        yield say(event.text);
      } else {
        yield event;
      }
    }
    if (!calls.length || last) {
      if (!content.trim() && tail) yield say(`${gap()}(Savant used all its steps for this turn. Send "continue" to let it go on.)`);
      break;
    }

    exchange.push({ role: "assistant", content: content || null, tool_calls: calls });
    let changed = false;
    let paused = false;
    for (const call of calls) {
      // The author pressed Stop: what is done stays, nothing new starts.
      run.signal?.throwIfAborted();
      if (late()) {
        paused = true;
        break;
      }
      let outcome: { result: string; step: string; changed?: boolean };
      try {
        outcome = yield* execute(call);
      } catch (error) {
        if (run.signal?.aborted) throw error;
        const message = error instanceof Error ? error.message : String(error);
        outcome = { result: `Error: ${message}`, step: `A step failed: ${clip(message, 160)}` };
      }
      if (outcome.step) yield say(`${tail.endsWith("\n") || !tail ? "" : "\n\n"}› ${outcome.step}\n`);
      exchange.push({ role: "tool", tool_call_id: call.id, content: outcome.result });
      changed ||= Boolean(outcome.changed);
    }
    if (handed.length) {
      yield { type: "handoff", handoff: handed };
      break;
    }
    if (paused) {
      yield* pause();
      break;
    }
    // The author has to answer before anything else happens. The questions are part of what Savant said,
    // so later turns read them in the history.
    if (asked) {
      const questions: AuthorQuestion[] = asked;
      yield say(`${gap()}${QUESTIONS_HEAD}\n${questions.map((q, i) => `${i + 1}. ${q.question}${q.options.map((o) => `\n   - ${o}`).join("")}`).join("\n")}`);
      yield { type: "questions", questions };
      break;
    }
    // Near the end of the turn, tell the model, so the text the author asked for still gets written.
    const left = MAX_ROUNDS - 1 - round;
    if (left <= 3) {
      const final = exchange[exchange.length - 1] as { content: string };
      final.content += `\n\nNote: ${left - 1} tool step${left === 2 ? "" : "s"} left in this turn before you must answer. ${mode === "auto" ? "If the author asked for text, call write_draft now with the sources the project has." : "Finish the plan now."}`;
    }
    // New sources and proposals are part of the project now: the next request reads them in place.
    if (changed) {
      ledger = await loadLedger(db, project.id);
      serialized = serialize();
    }
  }

  yield { type: "done", usage, latencyMs: Date.now() - started, chars: firstChars };
}
