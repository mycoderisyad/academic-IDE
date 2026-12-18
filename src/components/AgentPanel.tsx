"use client";

import { ArrowUp, Brain, ChevronDown, KeyRound, PanelRight, Plus, Square, SquarePen } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { DraftProposal, SupportResult } from "@/lib/agents/writer";
import { EMPTY_DRAFT } from "@/lib/agents/empty";
import { QUESTIONS_HEAD } from "@/lib/agents/questions";
import type { FigureSpec } from "@/lib/doc/figure";
import { blocksToNodes, routeBlocks, type CitationAttrs, type Picture } from "@/lib/doc/tiptap";
import type { AuthorQuestion, TimelineEvent } from "@/lib/db";
import { getTemplate, templateHeading, titlePlaceholders } from "@/lib/templates";
import { keyHeaders, useStoredKey } from "./apiKey";
import { ApiKeyDialog } from "./ApiKeyDialog";
import { clamp, startDrag } from "./drag";
import { figureDataUrl, figurePicture } from "./figure";
import { chipClass, Markdown, WithRefs, type OpenSource } from "./Markdown";
import { Picker, type PickerOption } from "./Picker";
import { leaveIfSignedOut } from "./session";
import type { EditorHandle } from "./DocEditor";
import { formatTokens, shortSource, type ProjectState, type SourceMeta } from "./types";

type Role = "chat" | "researcher" | "writer" | "citation" | "reviewer";
/** What happens with what the agents propose. "plan" belongs to Savant alone. */
type Mode = "review" | "auto" | "plan";
/** How Savant runs on the server: acting on its own, or planning only. */
type How = "auto" | "plan";
/** "default" leaves the level to each agent; the others are the levels SubQ documents for reasoning_effort. */
type Effort = "default" | "low" | "high" | "max";

const MODES: PickerOption<Mode>[] = [
  { id: "review", label: "Review", hint: "The agent proposes text and citations; you insert each one yourself." },
  { id: "auto", label: "Auto-insert", hint: "Proposals go straight into the document, under their headings. Undo with Ctrl+Z." },
  { id: "plan", label: "Plan", hint: "Savant changes nothing: it proposes a plan and waits for your approval." },
];

const EFFORTS: PickerOption<Effort>[] = [
  { id: "default", label: "Default", hint: "Each agent uses the level tuned for it: Savant and the Writer low, Citation and Reviewer high." },
  { id: "low", label: "Low", hint: "Least reasoning: fastest and cheapest." },
  { id: "high", label: "High", hint: "More reasoning for analysis and drafting. Slower: a long section can run into the time limit of one request." },
  { id: "max", label: "Max", hint: "Most reasoning, for hard questions over long inputs. Slowest and costliest." },
];

/** The author's choices in the message box, kept in this browser. */
const PREFS_KEY = "academic-ide:agent-prefs";

function storedPrefs(): { mode: Mode; effort: Effort } {
  const initial = { mode: "review" as Mode, effort: "default" as Effort };
  try {
    const saved = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? "{}") as { mode?: string; effort?: string };
    return {
      mode: MODES.find((m) => m.id === saved.mode)?.id ?? initial.mode,
      effort: EFFORTS.find((e) => e.id === saved.effort)?.id ?? initial.effort,
    };
  } catch {
    return initial;
  }
}

const ROLES: { id: Role; label: string; does: string; placeholder: string }[] = [
  {
    id: "chat",
    label: "Savant",
    does: "Ask, plan, look for sources or have a whole paper written, in your own words. Savant works out what the request needs, asks you when a decision is yours, and does it.",
    placeholder: "Ask a question, ask for sources on a topic, or ask for a section or a whole paper…",
  },
  {
    id: "researcher",
    label: "Researcher",
    does: "Surveys all sources on a question: what they agree on, where they differ, what is missing.",
    placeholder: "What question should the Researcher survey across all sources?",
  },
  {
    id: "writer",
    label: "Writer",
    does: "Writes a section for the open chapter. Every factual sentence comes with a verified citation; you choose to insert or discard.",
    placeholder: "What should the Writer write? e.g. “Write 1.1 Latar Belakang in three paragraphs.”",
  },
  {
    id: "citation",
    label: "Citation",
    does: "Finds the source that supports a sentence and inserts the citation. Sentences nothing supports are flagged.",
    placeholder: "Paste a sentence that needs a citation, or use the button above for the sentence at your cursor.",
  },
  {
    id: "reviewer",
    label: "Reviewer",
    does: "Reads sources, conversation and draft in one pass and lists the places where they contradict each other.",
    placeholder: "",
  },
];

const KIND_LABEL: Record<string, string> = {
  user: "You",
  assistant: "Savant",
  "agent:researcher": "Researcher",
  "agent:writer": "Writer",
  "agent:reviewer": "Reviewer",
  "agent:citation": "Citation",
  patch: "Edit",
  note: "Note",
};

const primaryBtn = "rounded bg-[#171717] px-2.5 py-1 text-xs font-medium text-white hover:bg-black disabled:opacity-40";
const quietBtn =
  "rounded border border-neutral-300 px-2.5 py-1 text-xs text-neutral-800 hover:bg-neutral-100 disabled:opacity-40";

/** A proposal as the panel shows it. It is rebuilt from its event, so it is still there after a reload. */
type Card =
  | {
      seq: number;
      session: number;
      tab: Role;
      kind: "draft";
      did: string;
      docTitle: string;
      proposal: Pick<DraftProposal, "summary" | "blocks" | "droppedCitations"> & { droppedFigures?: number; unused?: string[] };
      status: "open" | "inserted" | "discarded";
    }
  | {
      seq: number;
      session: number;
      tab: Role;
      kind: "support";
      claim: string;
      did: string | null;
      insertAt: number | null;
      result: Pick<SupportResult, "supported" | "note" | "citations">;
      inserted: number[];
    };

/** What only this browser session knows about a proposal: where its sentence is, and what was done with it just now. */
interface CardState {
  status?: "inserted" | "discarded";
  did?: string;
  insertAt?: number;
  inserted?: number[];
}

/**
 * The questions Savant asked before going on. Each has its suggested answers
 * as buttons; an own answer is typed in the message box as usual.
 */
function Questions(props: { questions: AuthorQuestion[]; disabled: boolean; onAnswer: (message: string) => void }) {
  const { questions } = props;
  const [picked, setPicked] = useState<Record<number, string>>({});
  const complete = questions.every((_, i) => picked[i]);
  const message = () => questions.map((q, i) => (questions.length > 1 ? `${i + 1}. ${q.question}\n   ${picked[i]}` : picked[i])).join("\n");
  return (
    <section className="mt-2 rounded border border-neutral-300" aria-label="Questions from Savant">
      <p className="border-b border-neutral-200 bg-[#fafafa] px-2 py-1 text-[11px] font-medium text-neutral-500">
        Savant needs your decision · pick an answer, or type your own below
      </p>
      <div className="space-y-3 px-2 py-2">
        {questions.map((q, i) => (
          <fieldset key={i} disabled={props.disabled}>
            <legend className="mb-1 text-neutral-900">
              {questions.length > 1 && <span className="text-neutral-500">{i + 1}. </span>}
              {q.question}
            </legend>
            <div className="flex flex-col gap-1">
              {q.options.map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={picked[i] === option}
                  onClick={() => (questions.length === 1 ? props.onAnswer(option) : setPicked((all) => ({ ...all, [i]: option })))}
                  className={`rounded border px-2 py-1 text-left text-xs leading-4 disabled:opacity-40 ${
                    picked[i] === option ? "border-[#171717] bg-[#171717] text-white" : "border-neutral-300 text-neutral-800 hover:bg-neutral-100"
                  }`}
                >
                  {option}
                </button>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
      {questions.length > 1 && (
        <footer className="flex items-center gap-2 border-t border-neutral-200 px-2 py-1.5">
          <button type="button" className={primaryBtn} disabled={!complete || props.disabled} onClick={() => props.onAnswer(message())}>
            Send answers
          </button>
          {!complete && <span className="text-[11px] text-neutral-500">Answer every question to continue.</span>}
        </footer>
      )}
    </section>
  );
}

type Handoff = NonNullable<TimelineEvent["handoff"]>;
/** How one request of a Savant turn ended. */
interface Outcome {
  paused?: boolean;
  handoff?: Handoff;
}
/** What the page sends by itself to continue a paused turn; not shown as a message of the author. */
const CONTINUE = "Continue the turn from where you stopped.";
/** Requests one turn may be continued over. */
const MAX_HOPS = 8;

export interface AgentPanelHandle {
  /** Find evidence for the sentence at the cursor of the open document. */
  citeSelection: () => void;
}

export function AgentPanel(props: {
  ref?: Ref<AgentPanelHandle>;
  projectId: string;
  events: TimelineEvent[];
  sources: SourceMeta[];
  findingsCount: number;
  context: ProjectState["context"];
  activeDoc: { did: string; title: string } | null;
  /** Every chapter of the document, in order; a proposal can hold text for more than one. */
  documents: { did: string; title: string }[];
  getEditor: (did?: string) => EditorHandle | null;
  onChanged: () => void;
  onOpenSource: OpenSource;
  onOpenFindings: () => void;
  onAddSource: () => void;
  onDeleteSource: (sid: string) => void;
  /** Template id of the project; decides how inserted headings are set. */
  template: string;
  /** The server has its own SubQ key, so the author's key is optional. */
  serverKey: boolean;
  onHide: () => void;
}) {
  const { projectId, events, sources, context, activeDoc, getEditor, onChanged, onOpenSource } = props;
  const [role, setRole] = useState<Role>("chat");
  const [prefs, setPrefs] = useState(storedPrefs);
  const { effort } = prefs;
  // Planning is Savant's; the other agents only know review and auto-insert.
  const mode: Mode = prefs.mode === "plan" && role !== "chat" ? "review" : prefs.mode;
  const how: How = mode === "plan" ? "plan" : "auto";
  const autoInsert = mode === "auto";
  /** The mode to go back to once a plan is approved. */
  const acting = useRef<Mode>(prefs.mode === "plan" ? "review" : prefs.mode);
  const choose = (patch: Partial<{ mode: Mode; effort: Effort }>) => {
    if (patch.mode && patch.mode !== "plan") acting.current = patch.mode;
    setPrefs((all) => {
      const next = { ...all, ...patch };
      try {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        // storage is full or switched off: the choice holds until the page is closed
      }
      return next;
    });
  };
  /** Sent with every request to an agent; nothing is sent for "default". */
  const withEffort = effort === "default" ? {} : { effort };
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<{
    who: string;
    role: Role;
    session: number;
    user: string;
    reasoning: string;
    content: string;
  } | null>(null);
  const latest = events.reduce((n, e) => Math.max(n, e.session), 1);
  // null = follow the latest session; a number = the session the author picked or started.
  const [picked, setPicked] = useState<number | null>(null);
  const session = picked ?? latest;
  const [showSessions, setShowSessions] = useState(false);
  const [local, setLocal] = useState<Record<number, CardState>>({});
  const abort = useRef<AbortController | null>(null);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement | null>(null);
  const box = useRef<HTMLTextAreaElement | null>(null);
  /** Height of the message box the author set by dragging; null = as tall as the text needs. */
  const [boxHeight, setBoxHeight] = useState<number | null>(null);

  // The message box grows with what is typed, up to a third of the window, then scrolls.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (boxHeight !== null) {
      el.style.height = `${boxHeight}px`;
      return;
    }
    el.style.height = "auto";
    el.style.height = `${clamp(el.scrollHeight + 2, 68, Math.round(window.innerHeight / 3))}px`;
  }, [input, boxHeight, role]);

  const resizeBox = (event: React.PointerEvent) => {
    const start = box.current?.offsetHeight ?? 68;
    // The box sits at the bottom of the panel, so dragging up makes it taller.
    startDrag(event, "y", (delta) => setBoxHeight(clamp(start - delta, 68, Math.round(window.innerHeight * 0.7))));
  };
  const ownKey = useStoredKey();
  const hasKey = Boolean(ownKey) || props.serverKey;
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [events.length, pending?.content, pending?.reasoning, role, session]);

  const sourceName = (sid: string) => {
    const s = sources.find((x) => x.sid === sid);
    return s ? shortSource(s) : sid;
  };
  // A Savant turn started before this page was loaded (or in another tab) is still running on the server.
  const [elsewhere, setElsewhere] = useState(false);
  const checkTurn = useCallback(async () => {
    const res = await fetch(`/api/projects/${projectId}/chat`).catch(() => null);
    const running = Boolean(res?.ok && ((await res.json().catch(() => null)) as { running?: boolean } | null)?.running);
    return running;
  }, [projectId]);
  useEffect(() => {
    void checkTurn().then(setElsewhere);
  }, [checkTurn]);
  const streaming = Boolean(pending);
  const changed = useRef(onChanged);
  useEffect(() => {
    changed.current = onChanged;
  });
  useEffect(() => {
    if (!elsewhere || streaming) return;
    // Its sources and its answer arrive with the refreshed history.
    const timer = setInterval(() => void checkTurn().then((running) => {
      setElsewhere(running);
      changed.current();
    }), 4000);
    return () => clearInterval(timer);
  }, [elsewhere, streaming, checkTurn]);
  const busy = streaming || elsewhere;
  const reading = `Savant is reading the whole project (about ${formatTokens(context.estimatedInput)} tokens)…`;

  async function post<T>(path: string, body?: unknown): Promise<T> {
    const res = await fetch(`/api/projects/${projectId}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...keyHeaders() },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: abort.current?.signal,
    });
    const json = await res.json().catch(() => null);
    // 401: no key, or SubQ rejected it. Ask for one.
    if (res.status === 401 && !leaveIfSignedOut(res)) setShowKey(true);
    if (!res.ok) throw new Error(json?.error ?? "The request failed.");
    return json as T;
  }

  async function guard(who: string, as: Role, user: string, work: () => Promise<void>) {
    if (busy) return;
    if (!hasKey) return setShowKey(true);
    setError(null);
    setPending({ who, role: as, session, user, reasoning: "", content: "" });
    const controller = new AbortController();
    abort.current = controller;
    try {
      await work();
    } catch (e) {
      // Stopped by the author: not an error.
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      abort.current = null;
      setPending(null);
      onChanged();
    }
  }

  /** The Writer writes what Savant handed over, each part in a request of its own. Every part ends as a proposal in the history. */
  const handWrite = async (handoff: Handoff, from = 0) => {
    for (let i = from; i < handoff.length; i += 1) {
      const part = handoff.length > 1 ? ` part ${i + 1} of ${handoff.length}` : "";
      setPending((p) => p && { ...p, who: "Writer", reasoning: `The Writer is writing${part} from the whole project. This takes a few minutes…`, content: "" });
      const body = { action: "write", from: "chat", instruction: handoff[i].instruction, did: handoff[i].did, session, last: i === handoff.length - 1, ...withEffort };
      // An empty answer of the Writer is usually gone when the same request is sent again.
      await post("agent", body).catch((e) => {
        if (!(e instanceof Error) || e.message !== EMPTY_DRAFT) throw e;
        return post("agent", body);
      });
      onChanged();
    }
  };

  const streamChat = (message: string, as: "chat" | "researcher", run: How = how, auto = false) =>
    guard(as === "chat" ? "Savant" : "Researcher", as, auto ? "" : message, async () => {
      // On a host that limits how long a request runs, Savant pauses in time and this page sends it on.
      let next: { message: string; auto: boolean } | null = { message, auto };
      for (let hop = 0; next; hop += 1) {
        const outcome: Outcome = await chatOnce(next.message, as, run, next.auto);
        next = null;
        if (outcome.handoff) await handWrite(outcome.handoff);
        else if (outcome.paused && hop < MAX_HOPS) next = { message: CONTINUE, auto: true };
      }
    });

  async function chatOnce(message: string, as: "chat" | "researcher", run: How, auto: boolean): Promise<Outcome> {
    {
      const outcome: Outcome = {};
      const res = await fetch(`/api/projects/${projectId}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...keyHeaders() },
        body: JSON.stringify({ message, role: as, session, mode: run, did: activeDoc?.did, auto, ...withEffort }),
        signal: abort.current?.signal,
      });
      if (res.status === 401 && !leaveIfSignedOut(res)) setShowKey(true);
      if (res.status === 409) void checkTurn().then(setElsewhere);
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => null))?.error ?? "The request failed.");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line) continue;
          const event = JSON.parse(line) as { type: string; text?: string; message?: string; key?: boolean; paused?: boolean; handoff?: Handoff | null };
          if (event.type === "done") {
            outcome.paused = Boolean(event.paused);
            outcome.handoff = event.handoff ?? undefined;
          }
          if (event.type === "error" && event.key) setShowKey(true);
          if (event.type === "reasoning") setPending((p) => p && { ...p, reasoning: p.reasoning + event.text });
          if (event.type === "content") setPending((p) => p && { ...p, content: p.content + event.text });
          if (event.type === "error") setError(event.message ?? "Savant returned an error.");
          // Savant added a source or proposed text on its own: show it while it carries on.
          if (event.type === "sources" || event.type === "draft" || event.type === "support") onChanged();
        }
      }
      return outcome;
    }
  }

  const write = (instruction: string) => {
    if (!activeDoc) return setError("Open the chapter you want the Writer to write into first.");
    const doc = activeDoc;
    // The proposal arrives with the refreshed history, as a card.
    return guard("Writer", "writer", instruction, async () => {
      await post("agent", { action: "write", instruction, did: doc.did, session, ...withEffort });
    });
  };

  const support = (claim: string, at: { did: string; insertAt: number } | null) =>
    guard("Citation", "citation", `Find evidence for: “${claim}”`, async () => {
      const result = await post<{ seq: number }>("agent", { action: "support", claim, session, ...withEffort });
      if (at) setLocal((all) => ({ ...all, [result.seq]: { ...all[result.seq], did: at.did, insertAt: at.insertAt } }));
    });

  const citeSelection = () => {
    setRole("citation");
    const editor = getEditor();
    const claim = editor?.claim();
    if (!editor || !claim) {
      setError("Put the cursor in a sentence of the open chapter (or select it), then try again.");
      return;
    }
    void support(claim.text, { did: editor.did, insertAt: claim.insertAt });
  };
  useImperativeHandle(props.ref, () => ({ citeSelection }));

  const review = () =>
    guard("Reviewer", "reviewer", "Check the whole project for contradictions.", async () => {
      await post("review", { session, ...withEffort });
      props.onOpenFindings();
    });

  function send() {
    const message = input.trim();
    if (!message || busy) return;
    // Ask for the key first and keep what was typed.
    if (!hasKey) return setShowKey(true);
    setInput("");
    if (role === "writer") void write(message);
    else if (role === "citation") void support(message, null);
    else if (role === "chat" || role === "researcher") void streamChat(message, role);
  }

  /** `quiet`: inserted without being asked to, so the cursor and the keyboard focus stay where the author has them. */
  async function insertDraft(card: Extract<Card, { kind: "draft" }>, quiet = false) {
    const editor = getEditor(card.did);
    if (!editor) {
      setError(`“${card.docTitle}” is not open. Open the document, then press Insert${quiet ? "" : " again"}.`);
      return;
    }
    // Figures are drawn here and go into the document as pictures.
    const pictures = new Map<FigureSpec, Picture>();
    for (const block of card.proposal.blocks) {
      if (block.type === "figure" && block.figure) pictures.set(block.figure, await figurePicture(block.figure));
    }
    const nodes = blocksToNodes(
      card.proposal.blocks,
      (level, title) => templateHeading(getTemplate(props.template), level, title),
      (figure) => pictures.get(figure) ?? null,
    );
    const placeholders = titlePlaceholders(props.template);
    // A paper written in one go holds parts the template keeps in chapters of their own (title page, abstract).
    const chapters = props.documents.flatMap((d) => {
      const handle = getEditor(d.did);
      return handle ? [{ did: d.did, content: handle.blocks() }] : [];
    });
    const routed = routeBlocks(card.did, chapters, nodes, placeholders);
    for (const [did, blocks] of routed) {
      if (did !== card.did) getEditor(did)?.insertBlocks(blocks, { placeholders, quiet: true });
    }
    editor.insertBlocks(routed.get(card.did) ?? [], { placeholders, unused: card.proposal.unused, quiet });
    settle(card.seq, "inserted");
  }

  /** Record what the author did with a proposal, here and with its event. */
  function settle(seq: number, status: "inserted" | "discarded") {
    setLocal((all) => ({ ...all, [seq]: { ...all[seq], status } }));
    void post("agent", { action: "card", seq, status }).catch(() => null);
  }

  function insertCitation(card: Extract<Card, { kind: "support" }>, index: number, quiet = false) {
    const editor = card.did ? getEditor(card.did) : null;
    if (!editor || card.insertAt === null) {
      setError("Open the chapter that contains this sentence to insert the citation.");
      return;
    }
    const c = card.result.citations[index];
    const attrs: CitationAttrs = { sid: c.sid, quote: c.quote, start: c.start, end: c.end };
    // Later insertions go after the chips already placed for this sentence.
    editor.insertCitations(card.insertAt + card.inserted.length * 2, [attrs], quiet);
    setLocal((all) => ({ ...all, [card.seq]: { ...all[card.seq], inserted: [...card.inserted, index] } }));
  }

  const cards = events.flatMap<Card>((e) => {
    const c = e.card;
    if (!c) return [];
    const mine = local[e.seq] ?? {};
    const base = { seq: e.seq, session: e.session, tab: c.tab as Role };
    return c.kind === "draft"
      ? [{ ...base, kind: "draft", did: c.did, docTitle: c.docTitle, proposal: c, status: mine.status ?? c.status ?? "open" }]
      : [{ ...base, kind: "support", claim: c.claim, did: mine.did ?? null, insertAt: mine.insertAt ?? null, result: c, inserted: mine.inserted ?? [] }];
  });
  // Auto-insert: what an agent proposes from now on goes into the document by itself. Proposals that were
  // already waiting when the page was loaded, or when the mode was switched on, stay with the author.
  const newest = events.reduce((n, e) => Math.max(n, e.seq), 0);
  const since = useRef<number | null>(null);
  const handled = useRef(new Set<number>());
  useEffect(() => {
    since.current = autoInsert ? newest : null;
    // Only the switch itself sets the mark; messages that arrive later must not move it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoInsert]);
  const insertNew = useRef<() => void>(() => {});
  useEffect(() => {
    insertNew.current = () => {
      if (since.current === null) return;
      for (const card of cards) {
        if (card.seq <= since.current || handled.current.has(card.seq)) continue;
        if (card.kind === "draft" && card.status === "open") {
          handled.current.add(card.seq);
          void insertDraft(card, true);
        } else if (card.kind === "support" && card.insertAt !== null && card.result.citations.length && !card.inserted.length) {
          // The passage closest to the sentence comes first.
          handled.current.add(card.seq);
          insertCitation(card, 0, true);
        }
      }
    };
  });
  useEffect(() => {
    if (autoInsert) insertNew.current();
  }, [autoInsert, events, local]);
  const hidden = new Set(cards.map((c) => c.seq));
  const current = ROLES.find((r) => r.id === role)!;
  // Each agent tab shows its own exchange, inside the chosen session. Savant still reads everything.
  const shown = events.filter((e) => e.session === session && e.role === role && !hidden.has(e.seq) && !e.auto);
  const shownCards = cards.filter((c) => c.session === session && c.tab === role);
  // Messages and proposals in the order they happened.
  const timeline = [...shown.map((e) => ({ seq: e.seq, e, card: undefined })), ...shownCards.map((card) => ({ seq: card.seq, e: undefined, card }))].sort(
    (a, b) => a.seq - b.seq,
  );
  const stop = () => {
    // A Savant turn runs on the server whether or not this page listens: ask the server to end it.
    // The stream then closes by itself, after what Savant did so far is saved.
    if (elsewhere || (pending?.role === "chat" && pending.who !== "Writer")) void fetch(`/api/projects/${projectId}/chat`, { method: "DELETE" }).catch(() => null);
    else abort.current?.abort();
  };
  // A plan is on the table: the last thing in this tab is Savant's answer to a request made in plan mode.
  const lastShown = shown[shown.length - 1];
  const planReady = mode === "plan" && !busy && lastShown?.kind === "assistant" && !lastShown.questions;
  // Questions wait for an answer as long as nothing was said after them.
  const openQuestions = role === "chat" && lastShown?.questions && timeline[timeline.length - 1]?.e === lastShown ? lastShown.seq : null;
  // The page was closed while a turn was being continued: the last answer still waits for its next step.
  const inSession = events.filter((e) => e.session === session);
  const lastAnswer = inSession.findLast((e) => e.kind === "assistant");
  // Parts of a handed-over paper the Writer already delivered come after Savant's answer, as proposals.
  const written = lastAnswer ? inSession.filter((e) => e.seq > lastAnswer.seq && e.card?.kind === "draft").length : 0;
  const nothingAfter = lastAnswer ? inSession.every((e) => e.seq <= lastAnswer.seq || e.card?.kind === "draft") : false;
  const unfinished =
    role === "chat" && !busy && lastAnswer && nothingAfter && (lastAnswer.handoff ? written < lastAnswer.handoff.length : lastAnswer.paused && written === 0)
      ? lastAnswer
      : null;
  const resume = () => {
    if (!unfinished) return;
    const handoff = unfinished.handoff;
    if (handoff) void guard("Writer", "chat", "", () => handWrite(handoff, written));
    else void streamChat(CONTINUE, "chat", "auto", true);
  };
  const approvePlan = () => {
    choose({ mode: acting.current });
    void streamChat("[plan approved] Carry out the plan above.", "chat", "auto");
  };
  const waiting = pending && pending.session === session && pending.role === role ? pending : null;
  const sessions = [...new Set([...events.map((e) => e.session), session])]
    .sort((a, b) => b - a)
    .map((n) => {
      const own = events.filter((e) => e.session === n);
      const first = own.find((e) => e.kind === "user")?.content ?? own[0]?.content ?? "";
      return { n, count: own.length, title: first.replace(/^\[to [^\]]+\]\s*/, "").slice(0, 60) || "Empty session", at: own[0]?.at ?? null };
    });
  const sendLabel = role === "writer" ? "Write" : role === "citation" ? "Find evidence" : mode === "plan" ? "Plan" : "Send";
  const iconBtn = "rounded p-1 text-neutral-600 hover:bg-neutral-200 hover:text-neutral-900 disabled:opacity-40";

  return (
    <aside aria-label="Agents" className="flex min-h-0 flex-1 flex-col border-l border-neutral-300 bg-white">
      <div className="border-b border-neutral-200 px-2 py-1.5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowSessions((v) => !v)}
            title="Sessions only tidy this panel. Savant reads every session, every source and the draft on each request; nothing is summarised."
            aria-expanded={showSessions}
            className="flex min-w-0 items-baseline gap-1.5 rounded px-1.5 py-1 text-left hover:bg-neutral-100"
          >
            <span className="shrink-0 text-[13px] font-semibold text-neutral-900">Session {session}</span>
            <span className="min-w-0 truncate text-xs text-neutral-500">{sessions.find((x) => x.n === session)?.title}</span>
            <ChevronDown size={12} aria-hidden className="shrink-0 self-center text-neutral-500" />
          </button>
          <button
            type="button"
            onClick={() => {
              setPicked(latest + 1);
              setShowSessions(false);
              setError(null);
            }}
            disabled={busy || session > latest || !events.some((e) => e.session === session)}
            title="Start a new session"
            aria-label="Start a new session"
            className={`ml-auto ${iconBtn}`}
          >
            <SquarePen size={16} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => setShowKey(true)}
            title={ownKey ? "API keys: your SubQ key is saved in this browser" : "Add your SubQ API key (Firecrawl and Scite are optional)"}
            aria-label="API keys"
            className={iconBtn}
          >
            <KeyRound size={16} aria-hidden />
          </button>
          <button type="button" onClick={props.onHide} title="Hide the agent panel" aria-label="Hide the agent panel" className={iconBtn}>
            <PanelRight size={16} aria-hidden />
          </button>
        </div>
        {showSessions && (
          <div className="mt-2 rounded border border-neutral-300 bg-white">
            <ul className="max-h-48 overflow-auto py-1" aria-label="Sessions">
              {sessions.map((x) => (
                <li key={x.n}>
                  <button
                    type="button"
                    onClick={() => {
                      setPicked(x.n);
                      setShowSessions(false);
                    }}
                    aria-current={x.n === session}
                    className={`flex w-full items-baseline gap-2 px-2 py-1 text-left text-xs hover:bg-neutral-100 ${
                      x.n === session ? "bg-[#ededed] font-medium" : ""
                    }`}
                  >
                    <span className="shrink-0 text-neutral-500">Session {x.n}</span>
                    <span className="min-w-0 flex-1 truncate text-neutral-900">{x.title}</span>
                    <span className="shrink-0 text-[11px] text-neutral-500">
                      {x.at ? new Date(x.at).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "new"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <p className="border-t border-neutral-200 px-2 py-1 text-[11px] leading-4 text-neutral-500">
              Savant still reads every session on each request.
            </p>
          </div>
        )}
        {!hasKey && (
          <div className="mt-1.5 flex items-center gap-2 rounded border border-neutral-300 bg-[#fafafa] px-2 py-1.5">
            <p className="min-w-0 flex-1 text-xs leading-4 text-neutral-800">Add your SubQ API key to use the agents.</p>
            <button type="button" onClick={() => setShowKey(true)} className={primaryBtn}>
              Add key
            </button>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-auto px-3 py-3 text-[13px] leading-5">
        {events.length === 0 && !pending && (
          <ol className="list-decimal space-y-1 pl-5 text-neutral-600">
            <li>Add your sources with the + below or in the left panel (PDF, Word, text or a link), or ask Savant to find them.</li>
            <li>Ask for anything here: a question, a plan, a section. Nothing is summarised or forgotten.</li>
            <li>Review what Savant proposes and insert it into the chapter, or pick Auto-insert below to have it placed for you.</li>
            <li>Run the Reviewer to catch contradictions before you submit.</li>
          </ol>
        )}
        {events.length > 0 && shown.length === 0 && shownCards.length === 0 && !waiting && (
          <p className="text-neutral-500">
            Nothing with {role === "chat" ? "Savant" : `the ${current.label}`} in session {session} yet. {current.does}
          </p>
        )}
        {timeline.map(({ e, card }) => {
          if (e) return (
            <div key={e.seq} className={e.kind === "user" ? "rounded bg-[#f5f5f5] px-2 py-1.5" : ""}>
              <p className="mb-0.5 text-[11px] font-medium text-neutral-500">
                {KIND_LABEL[e.kind] ?? e.kind} <span className="font-mono font-normal">e{e.seq}</span>
              </p>
              {e.kind === "user" ? (
                <div className="whitespace-pre-wrap text-neutral-900">
                  <WithRefs text={e.content} onOpenSource={onOpenSource} />
                </div>
              ) : (
                <Markdown text={e.questions ? e.content.split(`\n${QUESTIONS_HEAD}`)[0].split(QUESTIONS_HEAD)[0] : e.content} onOpenSource={onOpenSource} />
              )}
              {e.questions &&
                (e.seq === openQuestions ? (
                  <Questions questions={e.questions} disabled={busy} onAnswer={(message) => void streamChat(message, "chat")} />
                ) : (
                  <ol className="mt-1 list-decimal pl-5 text-neutral-600">
                    {e.questions.map((q, i) => (
                      <li key={i}>{q.question}</li>
                    ))}
                  </ol>
                ))}
              {e.added && (
                <div className="mt-2 rounded border border-neutral-300">
                  <p className="border-b border-neutral-200 bg-[#fafafa] px-2 py-1 text-[11px] font-medium text-neutral-500">
                    Sources Savant added · remove any you do not want
                  </p>
                  <ul>
                    {e.added.map((a) => {
                      const kept = sources.some((x) => x.sid === a.sid);
                      return (
                        <li key={a.sid} className="flex items-center gap-1.5 border-b border-neutral-100 px-2 py-1 last:border-b-0">
                          <span className={`min-w-0 flex-1 truncate text-xs ${kept ? "text-neutral-900" : "text-neutral-400 line-through"}`} title={a.title}>
                            <span className="font-mono">{a.sid}</span> {a.title}
                          </span>
                          {kept ? (
                            <>
                              <button type="button" className={quietBtn} onClick={() => onOpenSource(a.sid)}>
                                Open
                              </button>
                              <button type="button" className={quietBtn} onClick={() => props.onDeleteSource(a.sid)}>
                                Remove
                              </button>
                            </>
                          ) : (
                            <span className="text-xs text-neutral-500">Removed</span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          );
          if (!card) return null;
          return card.kind === "draft" ? (
            <section key={card.seq} className="rounded border border-neutral-300">
              <header className="border-b border-neutral-200 bg-[#fafafa] px-2 py-1.5">
                <p className="text-[11px] font-medium text-neutral-500">Writer · proposal for {card.docTitle}</p>
                <p className="text-neutral-900">{card.proposal.summary}</p>
              </header>
              <div className="max-h-72 space-y-2 overflow-auto px-2 py-2 font-serif text-[13px] leading-5">
                {card.proposal.blocks.map((b, i) =>
                  b.type === "heading" ? (
                    <p key={i} className="font-semibold">
                      {b.sentences.map((s) => s.text).join(" ")}
                    </p>
                  ) : (
                    <div key={i} className={b.type === "paragraph" ? "" : "rounded border border-neutral-200 p-1.5"}>
                      {b.type === "table" && b.table && (
                        <div className="mb-1 overflow-auto">
                          <table className="w-full border-collapse font-sans text-[11px] leading-4">
                            <thead>
                              <tr>
                                {b.table.header.map((cell, k) => (
                                  <th key={k} className="border border-neutral-300 bg-[#fafafa] px-1 py-0.5 text-left font-medium">
                                    {cell}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {b.table.rows.map((row, r) => (
                                <tr key={r}>
                                  {row.map((cell, k) => (
                                    <td key={k} className="border border-neutral-300 px-1 py-0.5 align-top">
                                      {cell}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      {b.type === "figure" && b.figure && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={figureDataUrl(b.figure)} alt="" className="mx-auto mb-1 block w-full max-w-sm" />
                      )}
                    <p>
                      {b.sentences.map((s, k) => (
                        <span key={k}>
                          {s.text}
                          {s.citations.map((c, j) => (
                            <button
                              key={j}
                              type="button"
                              title={`Evidence: “${c.quote}”`}
                              onClick={() => onOpenSource(c.sid, { start: c.start, end: c.end })}
                              className={`${chipClass} font-sans`}
                            >
                              {sourceName(c.sid)}
                            </button>
                          ))}{" "}
                        </span>
                      ))}
                    </p>
                    </div>
                  ),
                )}
              </div>
              <footer className="flex items-center gap-1.5 border-t border-neutral-200 px-2 py-1.5">
                {card.status === "open" ? (
                  <>
                    <button type="button" className={primaryBtn} onClick={() => void insertDraft(card)}>
                      Insert
                    </button>
                    <button
                      type="button"
                      className={quietBtn}
                      onClick={() => settle(card.seq, "discarded")}
                    >
                      Discard
                    </button>
                  </>
                ) : (
                  <span className="text-xs text-neutral-600">{card.status === "inserted" ? "Inserted into the document." : "Discarded."}</span>
                )}
                <span className="ml-auto text-[11px] text-neutral-500">
                  {card.proposal.blocks.reduce((n, b) => n + b.sentences.reduce((m, s) => m + s.citations.length, 0), 0)} citations verified
                  {card.proposal.droppedCitations > 0 && `, ${card.proposal.droppedCitations} removed (quote not found)`}
                  {(card.proposal.droppedFigures ?? 0) > 0 && `, ${card.proposal.droppedFigures} table/figure removed (empty, or values not in the cited sources)`}
                </span>
              </footer>
            </section>
          ) : (
            <section key={card.seq} className="rounded border border-neutral-300">
              <header className="border-b border-neutral-200 bg-[#fafafa] px-2 py-1.5">
                <p className="text-[11px] font-medium text-neutral-500">
                  Citation · {card.result.supported ? "evidence found" : "no supporting source"}
                </p>
                <p className="font-serif italic text-neutral-900">“{card.claim}”</p>
              </header>
              <div className="space-y-2 px-2 py-2">
                <p className="text-neutral-800">{card.result.note}</p>
                {card.result.citations.map((c, i) => (
                  <div key={i} className="rounded bg-[#f5f5f5] p-2">
                    <p className="text-xs font-medium text-neutral-900">{sourceName(c.sid)}</p>
                    <blockquote className="mt-1 border-l-2 border-neutral-400 pl-2 font-serif text-[13px] text-neutral-800">“{c.quote}”</blockquote>
                    <div className="mt-1.5 flex gap-1.5">
                      <button type="button" className={quietBtn} onClick={() => onOpenSource(c.sid, { start: c.start, end: c.end })}>
                        Open evidence
                      </button>
                      {card.insertAt !== null &&
                        (card.inserted.includes(i) ? (
                          <span className="self-center text-xs text-neutral-600">Citation inserted.</span>
                        ) : (
                          <button type="button" className={primaryBtn} onClick={() => insertCitation(card, i)}>
                            Insert citation
                          </button>
                        ))}
                    </div>
                  </div>
                ))}
                {!card.result.supported && (
                  <p className="text-xs text-neutral-600">Rewrite the sentence to match the sources, or add a source that supports it.</p>
                )}
              </div>
            </section>
          );
        })}

        {waiting && (
          <>
            {waiting.user && (
              <div className="rounded bg-[#f5f5f5] px-2 py-1.5">
                <p className="mb-0.5 text-[11px] font-medium text-neutral-500">You</p>
                <div className="whitespace-pre-wrap">{waiting.user}</div>
              </div>
            )}
            <div aria-live="polite">
              <p className="mb-0.5 text-[11px] font-medium text-neutral-500">{waiting.who}</p>
              {!waiting.content && (
                <p className="line-clamp-4 whitespace-pre-wrap text-xs italic text-neutral-500">{waiting.reasoning || reading}</p>
              )}
              <Markdown text={waiting.content} onOpenSource={onOpenSource} />
            </div>
          </>
        )}
        {elsewhere && !pending && <p className="text-xs italic text-neutral-500">Savant is still working on your last message. Its answer appears here when it is done.</p>}
        {pending && !waiting && <p className="text-xs italic text-neutral-500">{pending.who} is working in another tab…</p>}
        {unfinished && (
          <div className="flex items-center gap-2 rounded border border-neutral-300 bg-[#fafafa] px-2 py-1.5">
            <p className="min-w-0 flex-1 text-xs leading-4 text-neutral-800">
              {unfinished.handoff
                ? unfinished.handoff.length > 1
                  ? `The Writer wrote ${written} of ${unfinished.handoff.length} parts.`
                  : "The Writer has not written this yet."
                : "Savant paused before it was done."}
            </p>
            <button type="button" onClick={resume} className={primaryBtn}>
              Continue
            </button>
          </div>
        )}
        {planReady && (
          <div className="flex items-center gap-2 rounded border border-neutral-300 bg-[#fafafa] px-2 py-1.5">
            <p className="min-w-0 flex-1 text-xs leading-4 text-neutral-800">Approve the plan to let Savant carry it out, or reply to change it.</p>
            <button type="button" onClick={approvePlan} className={primaryBtn}>
              Approve and run
            </button>
          </div>
        )}
        {error && (
          <p role="alert" className="rounded bg-red-50 px-2 py-1.5 text-red-800">
            {error}
          </p>
        )}
        <div ref={end} />
      </div>

      <form
        className="relative border-t border-neutral-200 p-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (role === "reviewer") void review();
          else send();
        }}
      >
        {role !== "reviewer" && (
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize the message box"
            title="Drag to resize · double-click to fit the text"
            onPointerDown={resizeBox}
            onDoubleClick={() => setBoxHeight(null)}
            className="absolute -top-0.5 left-0 z-10 h-1.5 w-full cursor-row-resize touch-none bg-transparent transition-colors hover:bg-neutral-400 active:bg-[#171717]"
          />
        )}
        {/* What the chosen agent works on, and its one-click actions. */}
        <div className="mb-1.5 flex min-h-6 items-center gap-1.5 px-0.5 text-xs text-neutral-600">
          {(role === "chat" || role === "writer") && (
            <p className="min-w-0 truncate" title="The chapter last clicked in or scrolled to. Text for another chapter of the template is filed there.">
              Writing into <strong className="font-medium text-neutral-900">{activeDoc?.title ?? "no chapter open"}</strong>
            </p>
          )}
          {role === "researcher" && <p className="min-w-0 truncate">Surveys every source of the project</p>}
          {role === "citation" && (
            <button type="button" onClick={citeSelection} disabled={busy} className={quietBtn}>
              Cite the sentence at my cursor
            </button>
          )}
          {role === "reviewer" && (
            <>
              <p className="min-w-0 flex-1 truncate">Checks sources, conversation and draft for contradictions</p>
              <button type="button" onClick={props.onOpenFindings} className={quietBtn}>
                Findings ({props.findingsCount})
              </button>
            </>
          )}
        </div>
        <div className="rounded-md border border-neutral-300 bg-white focus-within:border-[#171717]">
          {role !== "reviewer" && (
            <textarea
              ref={box}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              rows={3}
              placeholder={current.placeholder}
              aria-label={`Message to ${current.label}`}
              title="Enter to send · Shift+Enter for a new line"
              className="block w-full resize-none rounded-md bg-transparent px-2.5 pb-1 pt-2 text-[13px] leading-5 focus:outline-none"
            />
          )}
          <div className="flex items-end gap-1 px-1 py-1">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
              <button
                type="button"
                onClick={props.onAddSource}
                title="Add a source: file or link"
                aria-label="Add a source: file or link"
                className="flex h-6 w-6 items-center justify-center rounded text-neutral-700 hover:bg-neutral-100 hover:text-neutral-900"
              >
                <Plus size={14} aria-hidden />
              </button>
              <Picker label="Agent" value={role} options={ROLES.map((r) => ({ id: r.id, label: r.label, hint: r.does }))} onChange={setRole} />
              {(role === "chat" || role === "writer" || role === "citation") && (
                <Picker label="Mode" value={mode} options={role === "chat" ? MODES : MODES.filter((m) => m.id !== "plan")} onChange={(id) => choose({ mode: id })} />
              )}
              <Picker label="Reasoning effort" value={effort} options={EFFORTS} onChange={(id) => choose({ effort: id })} icon={<Brain size={12} aria-hidden />} />
            </div>
            {busy ? (
              <button
                type="button"
                onClick={stop}
                title="Stop what the agent is doing. What it already did stays."
                aria-label="Stop"
                className="flex shrink-0 h-6 w-6 items-center justify-center rounded bg-[#171717] text-white hover:bg-black"
              >
                <Square size={10} fill="currentColor" aria-hidden />
              </button>
            ) : role === "reviewer" ? (
              <button type="submit" className={`shrink-0 ${primaryBtn}`}>
                Check the whole project
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                title={sendLabel}
                aria-label={sendLabel}
                className="flex shrink-0 h-6 w-6 items-center justify-center rounded bg-[#171717] text-white hover:bg-black disabled:opacity-40"
              >
                <ArrowUp size={14} aria-hidden />
              </button>
            )}
          </div>
        </div>
      </form>
      {showKey && <ApiKeyDialog serverKey={props.serverKey} onClose={() => setShowKey(false)} />}
    </aside>
  );
}
