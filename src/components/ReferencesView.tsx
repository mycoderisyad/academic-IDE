"use client";

import { CITATION_STYLES, type CitationStyle, type Entry } from "@/lib/citations/format";
import { shortSource, type SourceMeta, type Tab } from "./types";

export function EntryText({ entry }: { entry: Entry }) {
  const at = entry.italic ? entry.text.indexOf(entry.italic) : -1;
  if (at < 0 || !entry.italic) return <>{entry.text}</>;
  return (
    <>
      {entry.text.slice(0, at)}
      <i>{entry.italic}</i>
      {entry.text.slice(at + entry.italic.length)}
    </>
  );
}

/** The reference list, generated from the citations in the chapters. Nothing here is typed by hand. */
export function ReferencesView(props: {
  title: string;
  style: CitationStyle;
  entries: Entry[];
  uncited: SourceMeta[];
  onOpen: (tab: Tab) => void;
}) {
  const { entries, uncited, onOpen } = props;
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-[#ebebeb] px-6 py-6">
      <p className="mx-auto mb-3 max-w-[210mm] text-xs text-neutral-600">
        Built automatically from the citations in your chapters, in {CITATION_STYLES.find((s) => s.id === props.style)?.label} style.
        Change the style in the top bar and every citation and this list update together. Click an entry to open the source.
      </p>
      <div className="sheet mx-auto min-h-[120mm] max-w-[210mm] bg-white px-[2.54cm] py-[2.54cm] shadow-[0_1px_4px_rgba(0,0,0,0.25)]">
        <div className="sheet-content">
          <h1>{props.title}</h1>
          {entries.length === 0 && (
            <p style={{ textIndent: 0, textAlign: "center", color: "#525252" }}>
              No citations yet. Ask the Writer for a section, or use “Cite this sentence” on a sentence you wrote.
            </p>
          )}
          {entries.map((e) => (
            <p key={e.sid} className="reference-entry">
              <button type="button" onClick={() => onOpen({ kind: "source", sid: e.sid })} title="Open this source">
                <EntryText entry={e} />
              </button>
            </p>
          ))}
        </div>
      </div>
      {uncited.length > 0 && (
        <div className="mx-auto mt-4 max-w-[210mm] text-xs text-neutral-600">
          <p className="font-semibold text-neutral-800">In the project but not cited yet ({uncited.length})</p>
          <ul className="mt-1 columns-2 gap-6">
            {uncited.map((s) => (
              <li key={s.sid} className="truncate">
                <button type="button" className="hover:underline" onClick={() => onOpen({ kind: "source", sid: s.sid })}>
                  {shortSource(s)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
