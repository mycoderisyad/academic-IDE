"use client";

import { shortSource, type DocumentState, type FindingState, type SourceMeta, type Tab } from "./types";

const TYPE_LABEL: Record<string, string> = {
  draft_vs_source: "Draft contradicts a source",
  draft_vs_history: "Draft contradicts an earlier decision",
  history_vs_source: "Conversation contradicts a source",
  draft_vs_draft: "Draft contradicts itself",
  source_vs_source: "Two sources disagree",
};

const severityClass = (s: string) =>
  s === "high" ? "bg-neutral-900 text-white" : s === "medium" ? "bg-neutral-300 text-neutral-900" : "border border-neutral-300 text-neutral-700";

/** Every contradiction with both passages side by side, each one click from its origin. */
export function FindingsView(props: {
  findings: FindingState[];
  documents: DocumentState[];
  sources: SourceMeta[];
  onOpen: (tab: Tab) => void;
}) {
  const { findings, documents, sources, onOpen } = props;

  const where = (side: FindingState["a"]) => {
    if (side.kind === "source") {
      const s = sources.find((x) => x.sid === side.ref);
      return { label: `Source · ${s ? shortSource(s) : side.ref}`, action: "Open source at this passage" };
    }
    if (side.kind === "document") {
      return { label: `Draft · ${documents.find((d) => d.did === side.ref)?.title ?? side.ref}`, action: "Open chapter" };
    }
    return { label: `Conversation · message ${side.ref}`, action: null };
  };

  return (
    <div className="min-h-0 flex-1 overflow-auto bg-[#ebebeb] px-6 py-6">
      <div className="mx-auto max-w-4xl">
        <h1 className="text-lg font-semibold text-neutral-900">Consistency check</h1>
        <p className="mt-1 text-sm text-neutral-600">
          Found by the Reviewer in one pass over all sources, the whole conversation and the draft. Both quotes are verified to exist
          word for word; findings whose quotes could not be located are discarded.
        </p>
        {findings.length === 0 && <p className="mt-6 text-sm text-neutral-600">No contradictions on record. Run the Reviewer agent to check.</p>}
        <ol className="mt-4 space-y-4">
          {findings.map((f, n) => (
            <li key={f.id} className="rounded border border-neutral-300 bg-white">
              <header className="flex items-center gap-2 border-b border-neutral-200 px-4 py-2">
                <span className="text-sm font-semibold text-neutral-900">{n + 1}.</span>
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium uppercase ${severityClass(f.severity)}`}>{f.severity}</span>
                <span className="text-sm text-neutral-700">{TYPE_LABEL[f.type] ?? f.type.replaceAll("_", " ")}</span>
              </header>
              <p className="px-4 pt-3 text-sm text-neutral-900">{f.explanation}</p>
              <div className="grid gap-3 px-4 py-3 md:grid-cols-2">
                {[f.a, f.b].map((side, i) => {
                  const w = where(side);
                  return (
                    <div key={i} className="rounded bg-[#f5f5f5] p-3">
                      <p className="text-xs font-semibold text-neutral-700">{w.label}</p>
                      <p className="mt-1 text-sm text-neutral-900">{side.says}</p>
                      <blockquote className="mt-2 border-l-2 border-neutral-400 pl-2 font-serif text-sm text-neutral-800">“{side.quote}”</blockquote>
                      {w.action && (
                        <button
                          type="button"
                          className="mt-2 rounded border border-neutral-300 bg-white px-2 py-1 text-xs text-neutral-800 hover:bg-neutral-100"
                          onClick={() =>
                            onOpen(
                              side.kind === "source"
                                ? { kind: "source", sid: side.ref, highlight: { start: side.start, end: side.end } }
                                : { kind: "doc", did: side.ref },
                            )
                          }
                        >
                          {w.action}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              {f.suggestedFix && (
                <p className="border-t border-neutral-200 px-4 py-2 text-sm text-neutral-800">
                  <span className="font-semibold">Suggested fix: </span>
                  {f.suggestedFix}
                </p>
              )}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
