import type OpenAI from "openai";
import { addSource, loadLedger, type Db, type NewSource, type ProjectRow } from "../db";
import { estimateTokens, planBudget } from "../ledger/budget";
import { serializeLedger, sha256 } from "../ledger/serialize";
import { projectCalibration } from "../project";
import { stream, type SavantMessage, type SavantUsage, type ToolCall } from "../savant/client";
import type { ServiceKeys } from "../savant/key";
import { firecrawlKey, firecrawlSearch } from "../sources/firecrawl";
import { extractMetadata, readLink } from "../sources/ingest";
import { sciteTallies, type Tally } from "../sources/scite";
import { openAlex } from "../sources/openalex";
import type { SourceCandidate } from "../sources/types";
import { proposeDraft, proposeSupport } from "./actions";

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
  | { type: "done"; usage: SavantUsage | null; latencyMs: number; chars: number };

/** Requests to the model in one turn; each can carry several function calls. */
const MAX_ROUNDS = 14;
const MAX_SEARCHES = 6;
const MAX_ADDED = 6;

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

/** search_web needs a Firecrawl key, so it is offered only when there is one. */
const toolsFor = (mode: AgentMode, web: boolean): Tool[] =>
  mode === "plan" ? [SEARCH, ...(web ? [WEB] : [])] : [SEARCH, ...(web ? [WEB] : []), ADD, WRITE, EVIDENCE];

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
`.trim();

const AUTO = `
${COMMON}

What you can do yourself:
- Questions and discussion: answer from the project material.
- Sources: search_papers finds open-access literature, add_source puts the full text of a work in
  the project. When the author asks you to find sources, or asks for text on a topic the project has
  no sources for, search and add the most relevant works yourself (three to five good ones are
  better than many; at most ${MAX_ADDED} per turn). Some publishers refuse the download: when
  add_source fails, try another work. General knowledge is not a source.
- Search sparingly: you have ${MAX_SEARCHES} searches per turn (search_papers and search_web together). Two or three well-chosen queries are
  usually enough; then add the best matches instead of hunting for a perfect one. An everyday
  question seldom has a paper with that title: look for reviews of the science behind it.
- Writing: when the author wants text in the draft, call write_draft. Do not paste draft prose into
  your reply. If the topic has no sources yet, add sources first, then write.
- One sentence that needs a citation: find_evidence.

After your tool calls, close with two or three sentences: what you did, what was not possible, and
what the author should do next (for a draft: review the proposal and press Insert).
`.trim();

const PLAN = `
${COMMON}

PLAN MODE: do not change the project. You cannot add sources or write into the draft in this mode,
and you must not write draft prose in your reply.

Produce a plan the author can approve or correct:
1. The question or goal as you understand it, and anything you need the author to decide.
2. The sources: what the project already has, and what is missing. Use search_papers to list real
   candidate works, each with its id, authors, year and why it is needed.
3. The steps you will take in order once the plan is approved: which works you will add, which
   sections you will write and into which document.
Keep it compact. End by asking the author to approve the plan or change it.
`.trim();

function task(mode: AgentMode, active: { did: string; title: string } | null): string {
  const open = active ? `\n\nThe document open in the editor is ${active.did} ("${active.title}"); write there unless the author names another.` : "";
  return (mode === "plan" ? PLAN : AUTO) + open;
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
}

export async function* runAgent(run: AgentRun): AsyncGenerator<AgentEvent> {
  const { db, project, mode } = run;
  const calibration = projectCalibration(project);
  const started = Date.now();
  const found = new Map<string, SourceCandidate>();
  const webKey = firecrawlKey(run.keys?.firecrawl);
  const tools = toolsFor(mode, Boolean(webKey));
  const agentRun = { ...run, tab: "chat" as const };
  const exchange: SavantMessage[] = [];
  let added = 0;
  let searches = 0;
  let usage: SavantUsage | null = null;
  let firstChars = 0;

  let ledger = await loadLedger(db, project.id);
  const serialize = () => {
    const doc = ledger.documents.find((d) => d.did === run.activeDid) ?? ledger.documents[0] ?? null;
    return serializeLedger(ledger, task(mode, doc));
  };
  let serialized = serialize();

  /** Run one function call. Returns what the model is told, and what the author is shown. */
  async function* execute(call: ToolCall): AsyncGenerator<AgentEvent, { result: string; step: string; changed?: boolean }> {
    let args: Record<string, string>;
    try {
      args = JSON.parse(call.function.arguments || "{}") as Record<string, string>;
    } catch {
      return { result: "Error: the arguments were not valid JSON.", step: "" };
    }

    if (call.function.name === "search_papers") {
      const query = String(args.query ?? "").trim();
      if (searches >= MAX_SEARCHES) {
        return { result: `Not searched: the limit of ${MAX_SEARCHES} searches per turn is reached. Work with the results you have.`, step: "" };
      }
      searches += 1;
      const page = await openAlex.search(query, { pageSize: 10 });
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
      const proposal = await proposeDraft(agentRun, String(args.instruction ?? ""), doc.did);
      yield { type: "draft", proposal, docTitle: doc.title };
      const cited = proposal.blocks.reduce((n, b) => n + b.sentences.reduce((m, s) => m + s.citations.length, 0), 0);
      return {
        result: `The author now has the proposal for ${doc.did} ("${doc.title}") with an Insert button: ${proposal.blocks.length} blocks, ${cited} verified citations, ${proposal.droppedCitations} citations removed because the passage was not found. It is recorded in the history. Writer's summary: ${proposal.summary}`,
        step: `Wrote a proposal for “${doc.title}” (${cited} verified citations).`,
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

  for (let round = 0; ; round += 1) {
    const last = round >= MAX_ROUNDS - 1;
    const chars = serialized.chars.total + exchange.reduce((n, m) => n + JSON.stringify(m).length, 0);
    firstChars ||= chars;
    let calls: ToolCall[] = [];
    let content = "";
    for await (const event of stream({
      messages: [...serialized.messages, ...exchange],
      estimatedInputTokens: estimateTokens(chars, calibration),
      cacheKey: `project-${project.id}`,
      effort: "low",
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
    for (const call of calls) {
      // The author pressed Stop: what is done stays, nothing new starts.
      run.signal?.throwIfAborted();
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
