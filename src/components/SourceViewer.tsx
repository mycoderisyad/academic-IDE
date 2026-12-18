"use client";

import { useEffect, useRef, useState } from "react";
import type { Source } from "@/lib/ledger/schema";

const fieldClass = "w-full rounded border border-neutral-300 px-2 py-1 text-sm focus:border-[#171717] focus:outline-none";

/**
 * Read-only view of a source. "Text" is what was extracted from it and what the agents read,
 * scrolled to the quoted passage that serves as evidence; "Original" is the published PDF with
 * its figures, tables and layout, fetched from the publisher when it is opened.
 */
export function SourceViewer(props: {
  projectId: string;
  sid: string;
  highlight?: { start: number; end: number };
  onChanged: () => void;
}) {
  const { projectId, sid, highlight } = props;
  const [source, setSource] = useState<Source | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [view, setView] = useState<"text" | "original">("text");
  const mark = useRef<HTMLElement | null>(null);
  const url = `/api/projects/${projectId}/sources`;

  useEffect(() => {
    let live = true;
    fetch(`${url}?sid=${sid}`)
      .then(async (r) => {
        const json = await r.json();
        if (!live) return;
        if (r.ok) setSource(json.source);
        else setError(json.error ?? "Could not load the source.");
      })
      .catch(() => live && setError("Could not load the source."));
    return () => {
      live = false;
    };
  }, [url, sid]);

  useEffect(() => {
    mark.current?.scrollIntoView({ block: "center" });
  }, [source, highlight?.start]);

  if (error) return <div className="p-6 text-sm text-red-700">{error}</div>;
  if (!source) return <div className="p-6 text-sm text-neutral-500">Loading source…</div>;

  async function save(form: FormData) {
    if (!source) return;
    const next = {
      sid,
      title: String(form.get("title") ?? "").trim() || source.title,
      authors: String(form.get("authors") ?? "")
        .split(";")
        .map((a) => a.trim())
        .filter(Boolean),
      year: Number(form.get("year")) || null,
      container: String(form.get("container") ?? "").trim() || null,
      doi: String(form.get("doi") ?? "").trim() || null,
      url: String(form.get("url") ?? "").trim() || null,
    };
    const res = await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next) });
    if (!res.ok) return;
    setSource({ ...source, ...next });
    setEditing(false);
    props.onChanged();
  }

  const { text } = source;
  const ok = highlight && highlight.end <= text.length && highlight.start < highlight.end;
  const tab = (id: "text" | "original", label: string, title: string) => (
    <button
      type="button"
      onClick={() => setView(id)}
      aria-pressed={view === id}
      title={title}
      className={`rounded px-2 py-1 text-xs ${view === id ? "bg-[#171717] text-white" : "text-neutral-800 hover:bg-neutral-200"}`}
    >
      {label}
    </button>
  );
  const views = (
    <div className="flex items-center gap-1 border-b border-neutral-300 bg-[#f5f5f5] px-3 py-1.5">
      {tab("text", "Text", "The text extracted from the source: what the agents read and quote")}
      {tab("original", "Original", "The source as published, with its figures and tables")}
      {view === "original" && source.url && (
        <a href={source.url} target="_blank" rel="noreferrer" className="ml-auto text-xs text-neutral-600 underline">
          Open in a new tab
        </a>
      )}
    </div>
  );
  if (view === "original") {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-[#ebebeb]">
        {views}
        <iframe key={sid} src={`${url}/original?sid=${sid}`} title={`Original of ${source.title}`} className="min-h-0 w-full flex-1 border-0 bg-white" />
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {views}
    <div className="min-h-0 flex-1 overflow-auto bg-[#ebebeb] px-6 py-6">
      <article className="mx-auto max-w-[210mm] bg-white px-12 py-10 shadow-[0_1px_4px_rgba(0,0,0,0.25)]">
        <header className="mb-6 border-b border-neutral-200 pb-4">
          {editing ? (
            <form action={save} className="grid grid-cols-[7rem_1fr] items-center gap-x-3 gap-y-2 text-sm">
              <label htmlFor="src-title">Title</label>
              <input id="src-title" name="title" defaultValue={source.title} className={fieldClass} />
              <label htmlFor="src-authors">Authors</label>
              <input id="src-authors" name="authors" defaultValue={source.authors.join("; ")} placeholder="Family, Given; Family, Given" className={fieldClass} />
              <label htmlFor="src-year">Year</label>
              <input id="src-year" name="year" type="number" defaultValue={source.year ?? ""} className={`${fieldClass} w-28`} />
              <label htmlFor="src-container">Published in</label>
              <input id="src-container" name="container" defaultValue={source.container ?? ""} placeholder="Journal, book, website" className={fieldClass} />
              <label htmlFor="src-doi">DOI</label>
              <input id="src-doi" name="doi" defaultValue={source.doi ?? ""} className={fieldClass} />
              <label htmlFor="src-url">URL</label>
              <input id="src-url" name="url" defaultValue={source.url ?? ""} className={fieldClass} />
              <span />
              <div className="flex gap-2">
                <button type="submit" className="rounded bg-[#171717] px-3 py-1 text-xs font-medium text-white hover:bg-black">
                  Save details
                </button>
                <button type="button" onClick={() => setEditing(false)} className="rounded border border-neutral-300 px-3 py-1 text-xs hover:bg-neutral-100">
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <>
              <div className="flex items-start justify-between gap-4">
                <h1 className="font-serif text-xl font-semibold text-neutral-900">{source.title}</h1>
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  title="These details are used for citations and the reference list"
                  className="shrink-0 rounded border border-neutral-300 px-2 py-1 text-xs text-neutral-800 hover:bg-neutral-100"
                >
                  Edit details
                </button>
              </div>
              <p className="mt-1 text-sm text-neutral-600">
                {[source.authors.slice(0, 6).join("; ") + (source.authors.length > 6 ? " et al." : ""), source.year, source.container]
                  .filter(Boolean)
                  .join(" · ") || "No author or year recorded. Add them so citations are formatted correctly."}
              </p>
              <p className="mt-1 text-xs text-neutral-500">
                {source.doi && <>doi:{source.doi} · </>}
                {source.url && (
                  <>
                    <a href={source.url} target="_blank" rel="noreferrer" className="underline">
                      original link
                    </a>{" "}
                    ·{" "}
                  </>
                )}
                {text.length.toLocaleString("en-US")} characters · id {source.sid}
              </p>
            </>
          )}
          {ok && <p className="mt-3 rounded bg-[#fff6cc] px-2 py-1 text-xs text-neutral-800">Showing the passage used as evidence, highlighted below.</p>}
        </header>
        <div className="whitespace-pre-wrap font-serif text-[15px] leading-7 text-neutral-900">
          {ok ? (
            <>
              {text.slice(0, highlight.start)}
              <mark ref={mark} className="rounded-sm bg-[#ffe58a] px-0.5">
                {text.slice(highlight.start, highlight.end)}
              </mark>
              {text.slice(highlight.end)}
            </>
          ) : (
            text
          )}
        </div>
      </article>
    </div>
    </div>
  );
}
