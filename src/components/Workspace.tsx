"use client";

import { FileDown, PanelLeft, PanelRight, Printer } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildBibliography, CITATION_STYLES, type CitationStyle } from "@/lib/citations/format";
import { citedSids, type Node } from "@/lib/doc/tiptap";
import { getTemplate, plainTitle, referencesTitle as templateReferencesTitle, TEMPLATES } from "@/lib/templates";
import { AddSourceDialog } from "./AddSourceDialog";
import { AgentPanel, type AgentPanelHandle } from "./AgentPanel";
import { setCitationContext } from "./citations";
import { clamp, startDrag } from "./drag";
import { DocEditor, REFERENCES, type DocSave, type EditorHandle, type Position } from "./DocEditor";
import { Explorer } from "./Explorer";
import { FindingsView } from "./FindingsView";
import { leaveIfSignedOut } from "./session";
import { ReferencesSheet } from "./ReferencesView";
import { SourceViewer } from "./SourceViewer";
import { formatTokens, parsePageSetup, shortSource, tabKey, type PageSetup, type ProjectState, type Tab } from "./types";

/** Widths of the two side panels, in pixels. The author drags their inner edge; the choice is kept in this browser. */
const PANELS = { left: { initial: 250, min: 180, max: 520 }, right: { initial: 360, min: 300, max: 900 } } as const;
const WIDTHS_KEY = "academic-ide:panel-widths";
/** What the document keeps at least, whatever the panels ask for. */
const MIN_CENTRE = 360;

function storedWidths(): { left: number; right: number } {
  const initial = { left: PANELS.left.initial, right: PANELS.right.initial };
  if (typeof window === "undefined") return initial;
  try {
    const saved = JSON.parse(window.localStorage.getItem(WIDTHS_KEY) ?? "{}") as Partial<typeof initial>;
    return {
      left: clamp(Number(saved.left) || initial.left, PANELS.left.min, PANELS.left.max),
      right: clamp(Number(saved.right) || initial.right, PANELS.right.min, PANELS.right.max),
    };
  } catch {
    return initial;
  }
}

const resizeHandle =
  "absolute top-0 z-20 h-full w-1.5 cursor-col-resize touch-none bg-transparent transition-colors hover:bg-neutral-400 active:bg-[#171717]";

const headerBtn = "flex items-center gap-1.5 rounded bg-white/15 px-2 py-1 hover:bg-white/25";

export function Workspace({ projectId }: { projectId: string }) {
  const [state, setState] = useState<ProjectState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [showLeft, setShowLeft] = useState(true);
  const [showRight, setShowRight] = useState(true);
  const [widths, setWidths] = useState(storedWidths);
  /** Drag the inner edge of a side panel. The document in the middle always keeps a readable width. */
  const resize = (side: "left" | "right") => (event: React.PointerEvent) => {
    const start = widths[side];
    const other = side === "left" ? (showRight ? widths.right : 0) : showLeft ? widths.left : 0;
    let latest = widths;
    startDrag(
      event,
      "x",
      (delta) => {
        const wanted = start + (side === "left" ? delta : -delta);
        const next = clamp(wanted, PANELS[side].min, Math.min(PANELS[side].max, window.innerWidth - other - MIN_CENTRE));
        latest = { ...latest, [side]: next };
        setWidths((all) => ({ ...all, [side]: next }));
      },
      () => {
        try {
          window.localStorage.setItem(WIDTHS_KEY, JSON.stringify(latest));
        } catch {
          // storage is full or switched off: the width holds until the page is closed
        }
      },
    );
  };
  const resetWidth = (side: "left" | "right") => setWidths((all) => ({ ...all, [side]: PANELS[side].initial }));
  /** Heading at the top of the document view, for the outline. */
  const [position, setPosition] = useState<Position | null>(null);
  /** Chapter the agents write into: the one last clicked in, or scrolled to. */
  const [targetDid, setTargetDid] = useState<string | null>(null);
  const [jump, setJump] = useState<(Position & { n: number; refs?: string | true }) | null>(null);
  /** Reference entry reached from a citation in the text, and the passage that citation rests on. */
  const [marked, setMarked] = useState<{ sid: string; start: number; end: number } | null>(null);
  const handles = useRef(new Map<string, EditorHandle>());
  const agent = useRef<AgentPanelHandle | null>(null);
  const api = `/api/projects/${projectId}`;

  const refresh = useCallback(async () => {
    const res = await fetch(api, { cache: "no-store" });
    if (leaveIfSignedOut(res)) return;
    const json = await res.json();
    if (!res.ok) return setError(json.error ?? "Could not load the project.");
    setState(json as ProjectState);
  }, [api]);

  const open = useCallback((tab: Tab) => {
    if (tab.kind === "references") {
      // The reference list is the last sheet of the document, not a tab of its own.
      setActiveKey("doc");
      setJump({ did: "", heading: null, refs: tab.sid ?? true, n: Date.now() });
      return;
    }
    const key = tabKey(tab);
    setTabs((current) => (current.some((t) => tabKey(t) === key) ? current.map((t) => (tabKey(t) === key ? tab : t)) : [...current, tab]));
    setActiveKey(key);
    if (tab.kind === "doc") {
      setJump({ did: tab.did, heading: tab.heading ?? null, n: Date.now() });
      setTargetDid(tab.did);
    }
  }, []);

  // Load once and open the document (?tab=references | findings | d02 picks what to show first).
  useEffect(() => {
    let live = true;
    fetch(api, { cache: "no-store" })
      .then(async (res) => {
        if (leaveIfSignedOut(res)) return;
        const json = await res.json();
        if (!live) return;
        if (!res.ok) return setError(json.error ?? "Could not load the project.");
        const loaded = json as ProjectState;
        setState(loaded);
        const wanted = new URLSearchParams(window.location.search).get("tab");
        const doc = loaded.documents.find((d) => d.did === wanted) ?? loaded.documents[0];
        if (doc) open({ kind: "doc", did: doc.did });
        if (wanted === "references" || wanted === "findings") open({ kind: wanted });
      })
      .catch(() => live && setError("Could not load the project."));
    return () => {
      live = false;
    };
  }, [api, open]);

  const close = (key: string) => {
    const next = tabs.filter((t) => tabKey(t) !== key);
    setTabs(next);
    if (activeKey === key) setActiveKey(next.length ? tabKey(next[next.length - 1]) : null);
  };

  const send = useCallback(
    async (path: string, method: string, body?: unknown) => {
      await fetch(`${api}${path}`, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      await refresh();
    },
    [api, refresh],
  );

  const saveDoc = useCallback((doc: DocSave) => void send("/documents", "PUT", doc), [send]);
  const setHandle = useCallback((did: string, handle: EditorHandle | null) => {
    if (handle) handles.current.set(did, handle);
    else handles.current.delete(did);
  }, []);
  const onPosition = useCallback((next: Position, reason: "scroll" | "focus") => {
    if (reason === "scroll") setPosition(next);
    // The reference list is not something the agents write into.
    if (next.did === REFERENCES) return;
    // While the cursor is in a chapter, that chapter stays the target even if another one scrolls into view.
    if (reason === "focus" || !document.activeElement?.closest(".sheet-content")) setTargetDid(next.did);
  }, []);
  const getEditor = useCallback((did?: string) => handles.current.get(did ?? targetDid ?? "") ?? null, [targetDid]);

  const patchProject = async (patch: Record<string, string>) => {
    const res = await fetch(api, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
    if (res.ok) setState((await res.json()) as ProjectState);
  };

  const style = (state?.project.citation_style ?? "apa") as CitationStyle;
  const bibliography = useMemo(() => {
    const cited = (state?.documents ?? []).flatMap((d) => citedSids(d.contentJson as Node));
    return buildBibliography(style, state?.sources ?? [], cited);
  }, [state?.documents, state?.sources, style]);

  // Keep the citation chips in the editor in step with style, sources and numbering.
  useEffect(() => {
    setCitationContext(
      { style, sources: new Map((state?.sources ?? []).map((s) => [s.sid, s])), numbers: bibliography.numbers },
      (attrs) => {
        setMarked({ sid: attrs.sid, start: attrs.start, end: attrs.end });
        open({ kind: "references", sid: attrs.sid });
      },
    );
  }, [style, state?.sources, bibliography, open]);

  if (error) return <p className="p-8 text-sm text-red-700">{error}</p>;
  if (!state) return <p className="p-8 text-sm text-neutral-500">Loading project…</p>;

  const pageSetup = parsePageSetup(state.project.page_setup);
  const active = tabs.find((t) => tabKey(t) === activeKey) ?? null;
  const hasDocTab = tabs.some((t) => t.kind === "doc");
  const target = state.documents.find((d) => d.did === targetDid) ?? state.documents[0];
  const { context } = state;
  const fillPct = Math.min(100, context.fill * 100);
  const referencesTitle = templateReferencesTitle(state.project.template);
  const citedSet = new Set(bibliography.entries.map((e) => e.sid));

  const tabLabel = (tab: Tab) => {
    if (tab.kind === "doc") return "Document";
    if (tab.kind === "source") {
      const s = state.sources.find((x) => x.sid === tab.sid);
      return `Source · ${s ? shortSource(s) : tab.sid}`;
    }
    return "Consistency check";
  };

  return (
    <div className="grid h-screen grid-rows-[auto_1fr] bg-white text-neutral-900">
      <header className="flex items-center gap-3 bg-[#171717] px-3 py-1.5 text-white">
        <Link href="/" className="text-[13px] font-semibold hover:underline" title="All projects">
          Academic IDE
        </Link>
        <span className="truncate text-[13px] opacity-90">{state.project.title}</span>

        <div className="ml-auto flex items-center gap-1.5 text-xs">
          <a href={`${api}/export`} className={headerBtn} title="Download all chapters and the reference list as one Word file">
            <FileDown size={14} aria-hidden /> Word
          </a>
          <a
            href={`/project/${projectId}/print`}
            target="_blank"
            rel="noreferrer"
            className={headerBtn}
            title="Open the print view; choose “Save as PDF” in the print dialog"
          >
            <Printer size={14} aria-hidden /> Print / PDF
          </a>
        </div>
        <label
          className="flex items-center gap-1.5 text-xs"
          title="The format the Writer follows: heading numbering, abstract rules and register. Changing it also sets that format's citation style; chapters you already have stay as they are."
        >
          Format
          <select
            value={state.project.template}
            onChange={(e) => {
              const next = getTemplate(e.target.value);
              void patchProject({ template: next.id, ...(next.citationStyle ? { citation_style: next.citationStyle } : {}) });
            }}
            className="max-w-36 rounded bg-white/15 px-1 py-1 text-xs text-white focus:outline-none [&>option]:text-neutral-900"
          >
            {TEMPLATES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-xs" title="Changes every citation in the text and the reference list at once">
          Citation style
          <select
            value={style}
            onChange={(e) => void patchProject({ citation_style: e.target.value })}
            className="rounded bg-white/15 px-1 py-1 text-xs text-white focus:outline-none [&>option]:text-neutral-900"
          >
            {CITATION_STYLES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <div
          className="flex items-center gap-2 text-xs"
          title={`Everything the AI reads on every request: ${state.sources.length} sources, ${state.events.length} messages and ${state.documents.length} chapters = ${context.chars.toLocaleString("en-US")} characters. ${
            context.measured ? "Token count calibrated from real Savant usage." : "Token count estimated at 4.95 characters per token."
          }`}
        >
          <span>AI context</span>
          <div className="h-2 w-24 overflow-hidden rounded-full bg-white/25" role="img" aria-label={`Context ${fillPct.toFixed(1)}% full`}>
            <div className={`h-full ${context.fits ? "bg-white" : "bg-red-300"}`} style={{ width: `${Math.max(fillPct, 1)}%` }} />
          </div>
          <span className="tabular-nums">{formatTokens(context.estimatedInput)} / 4M tokens</span>
        </div>
      </header>

      <div className="grid min-h-0" style={{ gridTemplateColumns: [showLeft && `${widths.left}px`, "minmax(0,1fr)", showRight && `${widths.right}px`].filter(Boolean).join(" ") }}>
        <div className={showLeft ? "relative flex min-h-0 flex-col" : "hidden"}>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the project panel"
            title="Drag to resize · double-click to reset"
            onPointerDown={resize("left")}
            onDoubleClick={() => resetWidth("left")}
            className={`${resizeHandle} -right-0.5`}
          />
          <Explorer
            documents={state.documents}
            sources={state.sources}
            findings={state.findings}
            cited={citedSet}
            active={active}
            position={active?.kind === "doc" ? (position ?? { did: active.did, heading: null }) : null}
            onOpen={open}
            onNewDocument={async () => {
              const res = await fetch(`${api}/documents`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ title: `Chapter ${state.documents.length + 1}` }),
              });
              const { did } = (await res.json()) as { did: string };
              await refresh();
              open({ kind: "doc", did });
            }}
            onRenameDocument={(did, title) => void send("/documents", "PATCH", { did, title })}
            onDeleteDocument={(did) => void send(`/documents?did=${did}`, "DELETE")}
            onAddSource={() => setAdding(true)}
            onHide={() => setShowLeft(false)}
            onDeleteSource={(sid) => {
              close(`src:${sid}`);
              void send(`/sources?sid=${sid}`, "DELETE");
            }}
          />
        </div>

        <main className="flex min-h-0 min-w-0 flex-col">
          <div className="flex h-8 shrink-0 items-end gap-px overflow-x-auto border-b border-neutral-300 bg-[#f0f0f0] px-1" role="tablist">
            {!showLeft && (
              <button
                type="button"
                onClick={() => setShowLeft(true)}
                title="Show the project panel"
                aria-label="Show the project panel"
                className="mr-1 self-center rounded p-1 text-neutral-600 hover:bg-neutral-300 hover:text-neutral-900"
              >
                <PanelLeft size={16} aria-hidden />
              </button>
            )}
            {tabs.map((tab) => {
              const key = tabKey(tab);
              const label = tabLabel(tab);
              return (
                <div
                  key={key}
                  className={`flex h-7 max-w-56 shrink-0 items-center rounded-t border border-b-0 text-xs ${
                    key === activeKey ? "border-neutral-300 bg-white" : "border-transparent text-neutral-600 hover:bg-neutral-200"
                  }`}
                >
                  <button type="button" role="tab" aria-selected={key === activeKey} onClick={() => setActiveKey(key)} className="truncate px-2">
                    {label}
                  </button>
                  {tab.kind !== "doc" && (
                    <button type="button" aria-label={`Close ${label}`} onClick={() => close(key)} className="pr-1.5 text-neutral-400 hover:text-neutral-800">
                      ×
                    </button>
                  )}
                  {tab.kind === "doc" && <span className="w-2" />}
                </div>
              );
            })}
            {!showRight && (
              <button
                type="button"
                onClick={() => setShowRight(true)}
                title="Show the agent panel"
                aria-label="Show the agent panel"
                className="ml-auto self-center rounded p-1 text-neutral-600 hover:bg-neutral-300 hover:text-neutral-900"
              >
                <PanelRight size={16} aria-hidden />
              </button>
            )}
          </div>
          {/* The document stays mounted while other tabs are shown, so the cursor and scroll position survive. */}
          {hasDocTab && (
            <div className={active?.kind === "doc" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
              <DocEditor
                documents={state.documents}
                pageSetup={pageSetup}
                plainTitle={plainTitle(state.project.template)}
                jump={jump}
                onPageSetup={(next: PageSetup) => void patchProject({ page_setup: JSON.stringify(next) })}
                onSave={saveDoc}
                onNumbering={(did, numbering) => void send("/documents", "PATCH", { did, numbering })}
                onHandle={setHandle}
                onPosition={onPosition}
                references={
                  <ReferencesSheet
                    title={referencesTitle}
                    style={style}
                    entries={bibliography.entries}
                    key={`${pageSetup.size}-${pageSetup.orientation}-${pageSetup.margin}`}
                    pageSetup={pageSetup}
                    numbering={state.documents[state.documents.length - 1]?.numbering ?? "arabic"}
                    onOpenSource={(sid) =>
                      open({ kind: "source", sid, highlight: marked?.sid === sid ? { start: marked.start, end: marked.end } : undefined })
                    }
                  />
                }
                onCite={() => {
                  setShowRight(true);
                  agent.current?.citeSelection();
                }}
              />
            </div>
          )}
          {active?.kind === "source" && (
            <SourceViewer key={active.sid} projectId={projectId} sid={active.sid} highlight={active.highlight} onChanged={() => void refresh()} />
          )}
          {active?.kind === "findings" && (
            <FindingsView findings={state.findings} documents={state.documents} sources={state.sources} onOpen={open} />
          )}
          {!active && (
            <div className="p-10 text-sm text-neutral-600">
              <p className="font-medium text-neutral-900">Nothing is open.</p>
              <p className="mt-1">Pick a chapter or a source in the project panel.</p>
            </div>
          )}
        </main>

        <div className={showRight ? "relative flex min-h-0 flex-col" : "hidden"}>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the agent panel"
            title="Drag to resize · double-click to reset"
            onPointerDown={resize("right")}
            onDoubleClick={() => resetWidth("right")}
            className={`${resizeHandle} -left-0.5`}
          />
          <AgentPanel
            ref={agent}
            projectId={projectId}
            events={state.events}
            sources={state.sources}
            findingsCount={state.findings.length}
            context={context}
            activeDoc={target ? { did: target.did, title: target.title } : null}
            documents={state.documents}
            getEditor={getEditor}
            onChanged={() => void refresh()}
            onOpenSource={(sid, highlight) => open({ kind: "source", sid, highlight })}
            onOpenFindings={() => open({ kind: "findings" })}
            onAddSource={() => setAdding(true)}
            onDeleteSource={(sid) => {
              close(`src:${sid}`);
              void send(`/sources?sid=${sid}`, "DELETE");
            }}
            template={state.project.template}
            serverKey={state.serverKey}
            onHide={() => setShowRight(false)}
          />
        </div>
      </div>

      {adding && <AddSourceDialog projectId={projectId} onClose={() => setAdding(false)} onAdded={() => void refresh()} />}
    </div>
  );
}
