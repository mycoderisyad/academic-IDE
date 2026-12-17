"use client";

import { useEffect, useRef, useState } from "react";
import { keyHeaders } from "./apiKey";

type Mode = "file" | "link" | "text";
interface Row {
  name: string;
  status: "working" | "done" | "failed";
  detail: string;
}

const MODES: { id: Mode; label: string; help: string }[] = [
  { id: "file", label: "Files", help: "PDF, Word (.docx), .txt or .md. Title, authors and year are read from the document." },
  { id: "link", label: "Link", help: "A web page or a direct PDF link. The readable text of the page is saved as the source." },
  { id: "text", label: "Paste text", help: "Notes, an interview transcript, or text copied from anywhere." },
];

const inputClass =
  "w-full rounded border border-neutral-300 px-2 py-1.5 text-sm text-neutral-900 focus:border-[#171717] focus:outline-none";

/** Add sources by file, link or pasted text. Each one becomes part of the project's context. */
export function AddSourceDialog(props: { projectId: string; onClose: () => void; onAdded: () => void }) {
  const { projectId, onClose, onAdded } = props;
  const [mode, setMode] = useState<Mode>("file");
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const panel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function add(name: string, init: RequestInit) {
    setRows((r) => [...r, { name, status: "working", detail: "Reading and extracting details…" }]);
    const finish = (status: Row["status"], detail: string) =>
      setRows((r) => r.map((row) => (row.name === name && row.status === "working" ? { ...row, status, detail } : row)));
    try {
      // Savant reads title, authors and year from the source, so the author's key goes along.
      const res = await fetch(`/api/projects/${projectId}/sources`, {
        method: "POST",
        ...init,
        headers: { ...(init.headers as Record<string, string> | undefined), ...keyHeaders() },
      });
      const json = (await res.json().catch(() => null)) as { sid?: string; title?: string; chars?: number; error?: string } | null;
      if (!res.ok) return finish("failed", json?.error ?? "Could not add this source.");
      finish("done", `Added as ${json?.sid}: ${json?.title} (${(json?.chars ?? 0).toLocaleString("en-US")} characters)`);
      onAdded();
    } catch {
      finish("failed", "Network error.");
    }
  }

  async function run(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  }

  const onFiles = (list: FileList | null) =>
    run(async () => {
      for (const file of Array.from(list ?? [])) {
        const form = new FormData();
        form.append("file", file);
        await add(file.name, { body: form });
      }
    });

  const json = (body: unknown): RequestInit => ({ headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-source-title"
        tabIndex={-1}
        className="w-full max-w-lg rounded-lg bg-white shadow-xl focus:outline-none"
      >
        <header className="flex items-center justify-between border-b border-neutral-200 px-4 py-3">
          <h2 id="add-source-title" className="text-sm font-semibold text-neutral-900">
            Add sources
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded px-2 text-lg leading-none text-neutral-500 hover:bg-neutral-100">
            ×
          </button>
        </header>

        <div className="px-4 py-3">
          <div className="flex gap-1" role="tablist">
            {MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={mode === m.id}
                onClick={() => setMode(m.id)}
                className={`rounded px-3 py-1 text-xs ${mode === m.id ? "bg-[#171717] text-white" : "bg-neutral-100 text-neutral-700 hover:bg-neutral-200"}`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs leading-5 text-neutral-600">{MODES.find((m) => m.id === mode)!.help}</p>

          {mode === "file" && (
            <label className="mt-3 flex cursor-pointer flex-col items-center rounded border border-dashed border-neutral-400 px-4 py-6 text-center text-sm text-neutral-700 hover:bg-neutral-50">
              <span className="font-medium text-neutral-900">Choose files</span>
              <span className="mt-1 text-xs text-neutral-500">You can select several at once</span>
              <input
                type="file"
                multiple
                disabled={busy}
                accept=".pdf,.docx,.txt,.md,.markdown"
                className="sr-only"
                onChange={(e) => {
                  void onFiles(e.target.files);
                  e.target.value = "";
                }}
              />
            </label>
          )}

          {mode === "link" && (
            <form
              className="mt-3 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const link = url.trim();
                if (!link) return;
                setUrl("");
                void run(() => add(link, json({ url: link })));
              }}
            >
              <input
                type="url"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://…"
                aria-label="Link to a page or PDF"
                className={inputClass}
              />
              <button type="submit" disabled={busy} className="rounded bg-[#171717] px-3 text-sm font-medium text-white hover:bg-black disabled:opacity-40">
                Add
              </button>
            </form>
          )}

          {mode === "text" && (
            <form
              className="mt-3 flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!text.trim()) return;
                const name = title.trim() || "Pasted text";
                void run(async () => {
                  await add(name, json({ kind: "file", title: name, text }));
                  setTitle("");
                  setText("");
                });
              }}
            >
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" aria-label="Title" className={inputClass} />
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={7}
                placeholder="Paste the text here"
                aria-label="Source text"
                className={`${inputClass} resize-y`}
              />
              <button
                type="submit"
                disabled={busy || !text.trim()}
                className="self-end rounded bg-[#171717] px-3 py-1.5 text-sm font-medium text-white hover:bg-black disabled:opacity-40"
              >
                Add source
              </button>
            </form>
          )}

          {rows.length > 0 && (
            <ul className="mt-3 max-h-44 space-y-1 overflow-auto border-t border-neutral-200 pt-2 text-xs" aria-live="polite">
              {rows.map((r, i) => (
                <li key={i} className="flex gap-2">
                  <span className="w-12 shrink-0 font-medium text-neutral-900">
                    {r.status === "working" ? "…" : r.status === "done" ? "Added" : "Failed"}
                  </span>
                  <span className={r.status === "failed" ? "text-red-700" : "text-neutral-700"}>
                    <span className="break-all font-medium">{r.name}</span>: {r.detail}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <footer className="flex justify-end border-t border-neutral-200 px-4 py-2.5">
          <button type="button" onClick={onClose} className="rounded border border-neutral-300 px-3 py-1.5 text-sm text-neutral-800 hover:bg-neutral-100">
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
