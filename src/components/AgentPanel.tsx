"use client";

import { History, KeyRound, PanelRight, Plus, SquarePen } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { DraftProposal, SupportResult } from "@/lib/agents/writer";
import { blocksToNodes, type CitationAttrs } from "@/lib/doc/tiptap";
import type { TimelineEvent } from "@/lib/db";
import { getTemplate, templateHeading } from "@/lib/templates";
import { keyHeaders, useStoredKey } from "./apiKey";
import { ApiKeyDialog } from "./ApiKeyDialog";
import { leaveIfSignedOut } from "./session";
import type { EditorHandle } from "./DocEditor";
import { formatTokens, shortSource, type ProjectState, type SourceMeta } from "./types";

type Role = "chat" | "researcher" | "writer" | "citation" | "reviewer";

const ROLES: { id: Role; label: string; does: string; placeholder: string }[] = [
  {
    id: "chat",
    label: "Chat",
    does: "Talk about your project. Savant answers with every source, this whole conversation and the draft in view.",
    placeholder: "Ask anything about your sources or your draft…",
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

type OpenSource = (sid: string, highlight?: { start: number; end: number }) => void;

/** Render text with source ids (s0012) as buttons that open the source. */
function WithRefs(props: { text: string; onOpenSource: OpenSource }) {
  const parts = props.text.split(/(\[\[cite:s\d+\]\]|\bs\d{3,4}\b)/g);
  return (
    <>
      {parts.map((part, i) => {
        const sid = part.match(/s\d{3,4}/)?.[0];
        if (!sid || !/^(\[\[cite:s\d+\]\]|s\d{3,4})$/.test(part)) return <span key={i}>{part}</span>;
        return (
          <button key={i} type="button" onClick={() => props.onOpenSource(sid)} className={chipClass}>
            {sid}
          </button>
        );
      })}
    </>
  );
}

const chipClass = "mx-0.5 rounded bg-[#ededed] px-1 font-mono text-[11px] text-[#171717] hover:bg-[#d4d4d4]";
const primaryBtn = "rounded bg-[#171717] px-2.5 py-1 text-xs font-medium text-white hover:bg-black disabled:opacity-40";
const quietBtn =
  "rounded border border-neutral-300 px-2.5 py-1 text-xs text-neutral-800 hover:bg-neutral-100 disabled:opacity-40";

type Card =
  | { id: number; seq: number; session: number; kind: "draft"; did: string; docTitle: string; proposal: DraftProposal; status: "open" | "inserted" | "discarded" }
  | { id: number; seq: number; session: number; kind: "support"; claim: string; did: string | null; insertAt: number | null; result: SupportResult; inserted: number[] };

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
  getEditor: (did?: string) => EditorHandle | null;
  onChanged: () => void;
  onOpenSource: OpenSource;
  onOpenFindings: () => void;
  onAddSource: () => void;
  /** Template id of the project; decides how inserted headings are set. */
  template: string;
  /** The server has its own SubQ key, so the author's key is optional. */
  serverKey: boolean;
  onHide: () => void;
}) {
  const { projectId, events, sources, context, activeDoc, getEditor, onChanged, onOpenSource } = props;
  const [role, setRole] = useState<Role>("chat");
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
  const [cards, setCards] = useState<Card[]>([]);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement | null>(null);
  const cardId = useRef(0);
  const ownKey = useStoredKey();
  const hasKey = Boolean(ownKey) || props.serverKey;
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [events.length, cards.length, pending?.content, pending?.reasoning, role, session]);

  const sourceName = (sid: string) => {
    const s = sources.find((x) => x.sid === sid);
    return s ? shortSource(s) : sid;
  };
  const busy = Boolean(pending);
  const reading = `Savant is reading the whole project (about ${formatTokens(context.estimatedInput)} tokens)…`;

  async function post<T>(path: string, body?: unknown): Promise<T> {
    const res = await fetch(`/api/projects/${projectId}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...keyHeaders() },
      body: body === undefined ? undefined : JSON.stringify(body),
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
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending(null);
      onChanged();
    }
  }

  const streamChat = (message: string, as: "chat" | "researcher") =>
    guard(as === "chat" ? "Savant" : "Researcher", as, message, async () => {
      const res = await fetch(`/api/projects/${projectId}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...keyHeaders() },
        body: JSON.stringify({ message, role: as, session }),
      });
      if (res.status === 401 && !leaveIfSignedOut(res)) setShowKey(true);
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
          const event = JSON.parse(line) as { type: string; text?: string; message?: string; key?: boolean };
          if (event.type === "error" && event.key) setShowKey(true);
          if (event.type === "reasoning") setPending((p) => p && { ...p, reasoning: p.reasoning + event.text });
          if (event.type === "content") setPending((p) => p && { ...p, content: p.content + event.text });
          if (event.type === "error") setError(event.message ?? "Savant returned an error.");
        }
      }
    });

  const write = (instruction: string) => {
    if (!activeDoc) return setError("Open the chapter you want the Writer to write into first.");
    const doc = activeDoc;
    return guard("Writer", "writer", instruction, async () => {
      const proposal = await post<DraftProposal & { seq: number }>("agent", { action: "write", instruction, did: doc.did, session });
      setCards((c) => [
        ...c,
        { id: ++cardId.current, seq: proposal.seq, session, kind: "draft", did: doc.did, docTitle: doc.title, proposal, status: "open" },
      ]);
    });
  };

  const support = (claim: string, at: { did: string; insertAt: number } | null) =>
    guard("Citation", "citation", `Find evidence for: “${claim}”`, async () => {
      const result = await post<SupportResult & { seq: number }>("agent", { action: "support", claim, session });
      setCards((c) => [
        ...c,
        {
          id: ++cardId.current,
          seq: result.seq,
          session,
          kind: "support",
          claim,
          did: at?.did ?? null,
          insertAt: at?.insertAt ?? null,
          result,
          inserted: [],
        },
      ]);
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
      await post("review", { session });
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

  function insertDraft(card: Extract<Card, { kind: "draft" }>) {
    const editor = getEditor(card.did);
    if (!editor) {
      setError(`“${card.docTitle}” is not open. Open the document, then press Insert again.`);
      return;
    }
    editor.insertBlocks(blocksToNodes(card.proposal.blocks, (level, title) => templateHeading(getTemplate(props.template), level, title)));
    setCards((all) => all.map((c) => (c.id === card.id ? { ...card, status: "inserted" } : c)));
  }

  function insertCitation(card: Extract<Card, { kind: "support" }>, index: number) {
    const editor = card.did ? getEditor(card.did) : null;
    if (!editor || card.insertAt === null) {
      setError("Open the chapter that contains this sentence to insert the citation.");
      return;
    }
    const c = card.result.citations[index];
    const attrs: CitationAttrs = { sid: c.sid, quote: c.quote, start: c.start, end: c.end };
    // Later insertions go after the chips already placed for this sentence.
    editor.insertCitations(card.insertAt + card.inserted.length * 2, [attrs]);
    setCards((all) => all.map((x) => (x.id === card.id ? { ...card, inserted: [...card.inserted, index] } : x)));
  }

  const hidden = new Set(cards.map((c) => c.seq));
  const current = ROLES.find((r) => r.id === role)!;
  // Each agent tab shows its own exchange, inside the chosen session. Savant still reads everything.
  const shown = events.filter((e) => e.session === session && e.role === role && !hidden.has(e.seq));
  const shownCards = cards.filter((c) => c.session === session && (c.kind === "draft" ? role === "writer" : role === "citation"));
  const waiting = pending && pending.session === session && pending.role === role ? pending : null;
  const sessions = [...new Set([...events.map((e) => e.session), session])]
    .sort((a, b) => b - a)
    .map((n) => {
      const own = events.filter((e) => e.session === n);
      const first = own.find((e) => e.kind === "user")?.content ?? own[0]?.content ?? "";
      return { n, count: own.length, title: first.replace(/^\[to [^\]]+\]\s*/, "").slice(0, 60) || "Empty session", at: own[0]?.at ?? null };
    });
  const iconBtn = "rounded p-1 text-neutral-600 hover:bg-neutral-200 hover:text-neutral-900 disabled:opacity-40";

  return (
    <aside className="flex min-h-0 flex-1 flex-col border-l border-neutral-300 bg-white">
      <div className="border-b border-neutral-200 px-3 py-2">
        <div className="flex items-center gap-2">
          <h2 className="text-[13px] font-semibold text-neutral-900">Agents</h2>
          <span
            className="ml-auto text-[11px] text-neutral-500"
            title="Sessions only tidy this panel. Savant reads every session, every source and the draft on each request; nothing is summarised."
          >
            Session {session}
          </span>
          <button
            type="button"
            onClick={() => setShowSessions((v) => !v)}
            title="Earlier sessions"
            aria-label="Earlier sessions"
            aria-expanded={showSessions}
            className={iconBtn}
          >
            <History size={16} aria-hidden />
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
            className={iconBtn}
          >
            <SquarePen size={16} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => setShowKey(true)}
            title={ownKey ? "Your SubQ API key is saved in this browser" : "Add your SubQ API key"}
            aria-label="SubQ API key"
            className={iconBtn}
          >
            <KeyRound size={16} aria-hidden />
          </button>
          <button
            type="button"
            onClick={props.onHide}
            title="Hide the agent panel"
            aria-label="Hide the agent panel"
            className={`-mr-1.5 ${iconBtn}`}
          >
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
        <div className="mt-2 flex flex-wrap gap-1" role="tablist" aria-label="Agent">
          {ROLES.map((r) => (
            <button
              key={r.id}
              type="button"
              role="tab"
              aria-selected={role === r.id}
              onClick={() => setRole(r.id)}
              className={`rounded px-2 py-1 text-xs ${
                role === r.id ? "bg-[#171717] text-white" : "bg-neutral-100 text-neutral-700 hover:bg-neutral-200"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
        {!hasKey && (
          <div className="mt-2 flex items-center gap-2 rounded border border-neutral-300 bg-[#fafafa] px-2 py-1.5">
            <p className="min-w-0 flex-1 text-xs leading-4 text-neutral-800">Add your SubQ API key to use the agents.</p>
            <button type="button" onClick={() => setShowKey(true)} className={primaryBtn}>
              Add key
            </button>
          </div>
        )}
        <p className="mt-2 text-xs leading-4 text-neutral-600">{current.does}</p>
        {role === "writer" && (
          <p className="mt-1 text-xs text-neutral-900">
            Writing into: <strong>{activeDoc?.title ?? "no chapter open"}</strong>
          </p>
        )}
        {role === "citation" && (
          <button type="button" onClick={citeSelection} disabled={busy} className={`${primaryBtn} mt-2 w-full`}>
            Cite the sentence at my cursor
          </button>
        )}
        {role === "reviewer" && (
          <div className="mt-2 flex gap-1.5">
            <button type="button" onClick={review} disabled={busy} className={`${primaryBtn} flex-1`}>
              Check the whole project
            </button>
            <button type="button" onClick={props.onOpenFindings} className={quietBtn}>
              Findings ({props.findingsCount})
            </button>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-auto px-3 py-3 text-[13px] leading-5">
        {events.length === 0 && !pending && (
          <ol className="list-decimal space-y-1 pl-5 text-neutral-600">
            <li>Add your sources with the + below or in the left panel (PDF, Word, text or a link).</li>
            <li>Discuss them here. Nothing is summarised or forgotten.</li>
            <li>Ask the Writer for a section, then insert it into the chapter.</li>
            <li>Run the Reviewer to catch contradictions before you submit.</li>
          </ol>
        )}
        {events.length > 0 && shown.length === 0 && shownCards.length === 0 && !waiting && (
          <p className="text-neutral-500">
            Nothing with the {current.label === "Chat" ? "chat" : current.label} in session {session} yet.
          </p>
        )}
        {shown.map((e) => (
            <div key={e.seq} className={e.kind === "user" ? "rounded bg-[#f5f5f5] px-2 py-1.5" : ""}>
              <p className="mb-0.5 text-[11px] font-medium text-neutral-500">
                {KIND_LABEL[e.kind] ?? e.kind} <span className="font-mono font-normal">e{e.seq}</span>
              </p>
              <div className="whitespace-pre-wrap text-neutral-900">
                <WithRefs text={e.content} onOpenSource={onOpenSource} />
              </div>
            </div>
        ))}

        {shownCards.map((card) =>
          card.kind === "draft" ? (
            <section key={card.id} className="rounded border border-neutral-300">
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
                    <p key={i}>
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
                  ),
                )}
              </div>
              <footer className="flex items-center gap-1.5 border-t border-neutral-200 px-2 py-1.5">
                {card.status === "open" ? (
                  <>
                    <button type="button" className={primaryBtn} onClick={() => insertDraft(card)}>
                      Insert at cursor
                    </button>
                    <button
                      type="button"
                      className={quietBtn}
                      onClick={() => setCards((all) => all.map((c) => (c.id === card.id ? { ...card, status: "discarded" } : c)))}
                    >
                      Discard
                    </button>
                  </>
                ) : (
                  <span className="text-xs text-neutral-600">{card.status === "inserted" ? "Inserted into the chapter." : "Discarded."}</span>
                )}
                <span className="ml-auto text-[11px] text-neutral-500">
                  {card.proposal.blocks.reduce((n, b) => n + b.sentences.reduce((m, s) => m + s.citations.length, 0), 0)} citations verified
                  {card.proposal.droppedCitations > 0 && `, ${card.proposal.droppedCitations} removed (quote not found)`}
                </span>
              </footer>
            </section>
          ) : (
            <section key={card.id} className="rounded border border-neutral-300">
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
          ),
        )}

        {waiting && (
          <>
            <div className="rounded bg-[#f5f5f5] px-2 py-1.5">
              <p className="mb-0.5 text-[11px] font-medium text-neutral-500">You</p>
              <div className="whitespace-pre-wrap">{waiting.user}</div>
            </div>
            <div aria-live="polite">
              <p className="mb-0.5 text-[11px] font-medium text-neutral-500">{waiting.who}</p>
              {!waiting.content && (
                <p className="line-clamp-4 whitespace-pre-wrap text-xs italic text-neutral-500">{waiting.reasoning || reading}</p>
              )}
              <div className="whitespace-pre-wrap text-neutral-900">{waiting.content}</div>
            </div>
          </>
        )}
        {pending && !waiting && <p className="text-xs italic text-neutral-500">{pending.who} is working in another tab…</p>}
        {error && (
          <p role="alert" className="rounded bg-red-50 px-2 py-1.5 text-red-800">
            {error}
          </p>
        )}
        <div ref={end} />
      </div>

      {role !== "reviewer" && (
        <form
          className="border-t border-neutral-200 p-2"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <textarea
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
            className="w-full resize-none rounded border border-neutral-300 px-2 py-1.5 text-[13px] focus:border-[#171717] focus:outline-none"
          />
          <div className="mt-1 flex items-center gap-2">
            <button
              type="button"
              onClick={props.onAddSource}
              title="Add a source: file or link"
              aria-label="Add a source: file or link"
              className="rounded border border-neutral-300 p-1 text-neutral-700 hover:bg-neutral-100"
            >
              <Plus size={14} aria-hidden />
            </button>
            <span className="mr-auto text-[11px] text-neutral-500">Enter to send · Shift+Enter for a new line</span>
            <button type="submit" disabled={busy || !input.trim()} className={primaryBtn}>
              {role === "writer" ? "Write" : role === "citation" ? "Find evidence" : "Send"}
            </button>
          </div>
        </form>
      )}
      {showKey && <ApiKeyDialog serverKey={props.serverKey} onClose={() => setShowKey(false)} />}
    </aside>
  );
}
