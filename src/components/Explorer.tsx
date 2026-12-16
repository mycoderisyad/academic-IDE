"use client";

import { PanelLeft } from "lucide-react";
import { useState } from "react";
import type { Position } from "./DocEditor";
import { shortSource, type DocumentState, type FindingState, type SourceMeta, type Tab } from "./types";

function Section(props: { title: string; count?: number; action?: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="border-b border-neutral-200">
      <div className="flex items-center justify-between px-2 py-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-neutral-600"
        >
          <span className="w-3 text-neutral-400">{open ? "▾" : "▸"}</span>
          {props.title}
          {props.count !== undefined && <span className="font-normal text-neutral-400">({props.count})</span>}
        </button>
        {props.action}
      </div>
      {open && <div className="pb-2">{props.children}</div>}
    </section>
  );
}

const rowClass = (active: boolean) =>
  `group flex w-full items-center text-[13px] ${active ? "bg-[#e5e5e5] text-neutral-900" : "text-neutral-800 hover:bg-neutral-200/70"}`;
const actionClass = "rounded px-1.5 py-0.5 text-[11px] font-medium text-[#171717] hover:bg-[#e5e5e5]";
const iconClass = "hidden h-6 w-6 shrink-0 rounded text-xs text-neutral-500 hover:bg-neutral-300 hover:text-neutral-900 group-hover:block group-focus-within:block";
const hintClass = "px-6 py-1 text-xs leading-4 text-neutral-500";

function headings(doc: DocumentState): { level: number; text: string }[] {
  const content = (doc.contentJson as { content?: { type: string; attrs?: { level?: number }; content?: { text?: string }[] }[] })
    ?.content;
  if (!Array.isArray(content)) return [];
  return content
    .filter((n) => n.type === "heading")
    .map((n) => ({ level: n.attrs?.level ?? 1, text: (n.content ?? []).map((c) => c.text ?? "").join("") }))
    .filter((h) => h.text);
}

/** A chapter's own title repeated as its first heading is not listed twice in the outline. */
function isTitle(doc: DocumentState, index: number): boolean {
  const h = headings(doc)[index];
  return Boolean(h) && h.level === 1 && h.text.toLowerCase() === doc.title.toLowerCase();
}

export function Explorer(props: {
  documents: DocumentState[];
  sources: SourceMeta[];
  findings: FindingState[];
  /** Sources cited somewhere in the chapters. */
  cited: Set<string>;
  active: Tab | null;
  /** Where the document view is scrolled to; null when another tab is shown. */
  position: Position | null;
  onOpen: (tab: Tab) => void;
  onNewDocument: () => void;
  onRenameDocument: (did: string, title: string) => void;
  onDeleteDocument: (did: string) => void;
  onAddSource: () => void;
  onDeleteSource: (sid: string) => void;
  onHide: () => void;
}) {
  const { documents, sources, findings, active, position, onOpen } = props;
  const high = findings.filter((f) => f.severity === "high").length;

  return (
    <nav aria-label="Project explorer" className="min-h-0 flex-1 overflow-auto border-r border-neutral-300 bg-[#fafafa]">
      <div className="sticky top-0 z-10 flex h-8 items-center justify-between border-b border-neutral-300 bg-[#fafafa] pl-3 pr-1.5">
        <h2 className="text-[13px] font-semibold text-neutral-900">Project</h2>
        <button
          type="button"
          onClick={props.onHide}
          title="Hide the project panel"
          aria-label="Hide the project panel"
          className="rounded p-1 text-neutral-600 hover:bg-neutral-200 hover:text-neutral-900"
        >
          <PanelLeft size={16} aria-hidden />
        </button>
      </div>
      <Section
        title="Outline"
        count={documents.length}
        action={
          <button type="button" className={actionClass} onClick={props.onNewDocument}>
            + Chapter
          </button>
        }
      >
        {documents.map((d) => (
          <div key={d.did}>
            <div className={rowClass(position?.did === d.did && (position.heading === null || isTitle(d, position.heading)))}>
              <button
                type="button"
                className={`min-w-0 flex-1 truncate py-1 pl-6 text-left ${position?.did === d.did ? "font-semibold" : ""}`}
                onClick={() => onOpen({ kind: "doc", did: d.did })}
              >
                {d.title}
              </button>
              <button
                type="button"
                className={iconClass}
                title="Rename chapter"
                aria-label={`Rename ${d.title}`}
                onClick={() => {
                  const title = window.prompt("Chapter title", d.title)?.trim();
                  if (title && title !== d.title) props.onRenameDocument(d.did, title);
                }}
              >
                ✎
              </button>
              <button
                type="button"
                className={iconClass}
                title="Delete chapter"
                aria-label={`Delete ${d.title}`}
                onClick={() => window.confirm(`Delete “${d.title}” and its text? This cannot be undone.`) && props.onDeleteDocument(d.did)}
              >
                ×
              </button>
            </div>
            {headings(d).map((h, i) =>
              isTitle(d, i) ? null : (
                <button
                  key={i}
                  type="button"
                  title={`Go to “${h.text}”`}
                  onClick={() => onOpen({ kind: "doc", did: d.did, heading: i })}
                  className={`block w-full truncate py-0.5 pr-2 text-left text-xs ${
                    position?.did === d.did && position.heading === i
                      ? "bg-[#e5e5e5] font-medium text-neutral-900"
                      : "text-neutral-500 hover:bg-neutral-200/70 hover:text-neutral-900"
                  }`}
                  style={{ paddingLeft: `${24 + h.level * 10}px` }}
                >
                  {h.text}
                </button>
              ),
            )}
          </div>
        ))}
        <div className={rowClass(position?.did === "references")}>
          <button
            type="button"
            title="The reference list is built automatically from the citations in your chapters"
            className="min-w-0 flex-1 truncate py-1 pl-6 text-left"
            onClick={() => onOpen({ kind: "references" })}
          >
            References <span className="text-xs text-neutral-500">· {props.cited.size} cited</span>
          </button>
        </div>
      </Section>

      <Section
        title="Sources"
        count={sources.length}
        action={
          <button type="button" className={actionClass} onClick={props.onAddSource}>
            + Add
          </button>
        }
      >
        {sources.length === 0 && (
          <p className={hintClass}>
            Nothing here yet. Add PDFs, Word files, text or links. Every source stays in the AI&apos;s context in full, so you never
            upload it again.
          </p>
        )}
        {sources.map((s) => (
          <div key={s.sid} className={rowClass(active?.kind === "source" && active.sid === s.sid)}>
            <button
              type="button"
              title={`${s.title}\n${s.chars.toLocaleString("en-US")} characters`}
              className="min-w-0 flex-1 py-1 pl-6 text-left"
              onClick={() => onOpen({ kind: "source", sid: s.sid })}
            >
              <span className="flex items-baseline gap-1.5">
                <span className="truncate">{shortSource(s)}</span>
                {!props.cited.has(s.sid) && (
                  <span className="shrink-0 text-[11px] text-neutral-400" title="Not cited in any chapter yet, so it is not in the reference list">
                    not cited
                  </span>
                )}
              </span>
              {s.authors.length > 0 && <span className="block truncate text-xs text-neutral-500">{s.title}</span>}
            </button>
            <button
              type="button"
              className={iconClass}
              title="Remove source"
              aria-label={`Remove ${s.title}`}
              onClick={() =>
                window.confirm(`Remove “${s.title}” from the project? Citations that point to it will be marked as missing.`) &&
                props.onDeleteSource(s.sid)
              }
            >
              ×
            </button>
          </div>
        ))}
      </Section>

      <Section title="Consistency check" count={findings.length}>
        {findings.length === 0 ? (
          <p className={hintClass}>
            No findings. Use the Reviewer agent to compare your draft, your conversation and all sources for contradictions.
          </p>
        ) : (
          <div className={rowClass(active?.kind === "findings")}>
            <button type="button" className="min-w-0 flex-1 py-1 pl-6 text-left" onClick={() => onOpen({ kind: "findings" })}>
              {findings.length} contradiction{findings.length === 1 ? "" : "s"} found
              {high > 0 && <span className="ml-1.5 rounded bg-neutral-900 px-1 py-0.5 text-[10px] font-medium uppercase text-white">{high} high</span>}
            </button>
          </div>
        )}
      </Section>
    </nav>
  );
}
