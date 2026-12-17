"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { leaveIfSignedOut, signOut } from "@/components/session";
import { TEMPLATES } from "@/lib/templates";

interface Project {
  id: string;
  title: string;
  template: string;
  created_at: string;
}

const rowBtn =
  "shrink-0 rounded border border-neutral-300 px-2 py-0.5 text-xs text-neutral-700 hover:bg-neutral-100 disabled:opacity-40";

export default function Home() {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [email, setEmail] = useState("");
  const [title, setTitle] = useState("");
  const [template, setTemplate] = useState("blank");
  const [busy, setBusy] = useState(false);
  /** The project being renamed, and the name typed so far. */
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function rename() {
    if (!renaming) return;
    const { id, title: next } = renaming;
    setRenaming(null);
    if (!next.trim() || next.trim() === projects?.find((p) => p.id === id)?.title) return;
    const res = await fetch(`/api/projects/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: next.trim() }),
    });
    if (leaveIfSignedOut(res)) return;
    if (!res.ok) return setError("The project could not be renamed.");
    setProjects((all) => all?.map((p) => (p.id === id ? { ...p, title: next.trim() } : p)) ?? null);
  }

  async function remove(project: Project) {
    if (!window.confirm(`Delete “${project.title}” with its sources, chapters and conversation? This cannot be undone.`)) return;
    const res = await fetch(`/api/projects/${project.id}`, { method: "DELETE" });
    if (leaveIfSignedOut(res)) return;
    if (!res.ok) return setError("The project could not be deleted.");
    setProjects((all) => all?.filter((p) => p.id !== project.id) ?? null);
  }

  useEffect(() => {
    fetch("/api/projects")
      .then(async (r) => {
        if (leaveIfSignedOut(r)) return;
        const j = await r.json();
        setProjects(j.projects ?? []);
        setEmail(j.user?.email ?? "");
      })
      .catch(() => setProjects([]));
  }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    const res = await fetch("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, template }),
    });
    if (leaveIfSignedOut(res)) return;
    const json = await res.json();
    if (res.ok) router.push(`/project/${json.project.id}`);
    else setBusy(false);
  }

  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-16 text-neutral-900">
      {email && (
        <p className="mb-6 flex items-center justify-end gap-3 text-xs text-neutral-500">
          {email}
          <button type="button" onClick={signOut} className="font-medium text-neutral-900 underline underline-offset-2">
            Sign out
          </button>
        </p>
      )}
      <h1 className="flex items-center gap-2.5 text-2xl font-semibold">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icon.svg" alt="" width={28} height={28} />
        Academic IDE
      </h1>
      <p className="mt-2 text-sm leading-6 text-neutral-600">
        A writing workspace where every source, the whole discussion and the draft stay in one context. No new
        chats, no summaries, no re-uploading.
      </p>
      <ol className="mt-4 grid gap-2 text-sm text-neutral-700 sm:grid-cols-4">
        {[
          ["Add sources", "PDF, Word, text or links, kept in full."],
          ["Discuss", "One long session that never forgets."],
          ["Write", "Sections arrive with verified citations."],
          ["Check", "Contradictions found before you submit."],
        ].map(([head, body], i) => (
          <li key={head} className="rounded border border-neutral-200 bg-white p-3">
            <p className="font-medium text-neutral-900">
              {i + 1}. {head}
            </p>
            <p className="mt-1 text-xs leading-4 text-neutral-600">{body}</p>
          </li>
        ))}
      </ol>

      <form onSubmit={create} className="mt-8 flex flex-wrap items-end gap-3 rounded border border-neutral-200 bg-white p-4">
        <label className="flex min-w-56 flex-1 flex-col gap-1 text-xs font-medium text-neutral-600">
          Project title
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Vitamin D supplementation and clinical outcomes"
            className="rounded border border-neutral-300 px-2 py-1.5 text-sm font-normal text-neutral-900 focus:border-[#171717] focus:outline-none"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-neutral-600">
          Template
          <select
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            className="rounded border border-neutral-300 px-2 py-1.5 text-sm font-normal text-neutral-900"
          >
            {TEMPLATES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <p className="order-last w-full text-xs text-neutral-500">{TEMPLATES.find((t) => t.id === template)?.description}</p>
        <button
          type="submit"
          disabled={busy || !title.trim()}
          className="rounded bg-[#171717] px-4 py-1.5 text-sm font-medium text-white hover:bg-[#000000] disabled:opacity-50"
        >
          Create project
        </button>
      </form>

      <h2 className="mt-10 text-xs font-semibold uppercase tracking-wide text-neutral-500">Projects</h2>
      <ul className="mt-2 divide-y divide-neutral-200 border-y border-neutral-200">
        {projects === null && <li className="py-3 text-sm text-neutral-500">Loading…</li>}
        {projects?.length === 0 && <li className="py-3 text-sm text-neutral-500">No projects yet.</li>}
        {projects?.map((p) => (
          <li key={p.id} className="flex items-center gap-3 py-2 text-sm">
            {renaming?.id === p.id ? (
              <form
                className="flex min-w-0 flex-1 items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void rename();
                }}
              >
                <input
                  autoFocus
                  value={renaming.title}
                  onChange={(e) => setRenaming({ id: p.id, title: e.target.value })}
                  onKeyDown={(e) => e.key === "Escape" && setRenaming(null)}
                  aria-label="Project title"
                  className="min-w-0 flex-1 rounded border border-neutral-300 px-2 py-1 text-sm focus:border-[#171717] focus:outline-none"
                />
                <button type="submit" disabled={!renaming.title.trim()} className={rowBtn}>
                  Save
                </button>
                <button type="button" onClick={() => setRenaming(null)} className={rowBtn}>
                  Cancel
                </button>
              </form>
            ) : (
              <>
                <Link href={`/project/${p.id}`} className="min-w-0 flex-1 truncate py-1 font-medium hover:underline">
                  {p.title}
                </Link>
                <span className="shrink-0 text-xs text-neutral-500">{new Date(p.created_at).toLocaleDateString("en-GB")}</span>
                <button type="button" onClick={() => setRenaming({ id: p.id, title: p.title })} className={rowBtn}>
                  Rename
                </button>
                <button type="button" onClick={() => void remove(p)} className={`${rowBtn} hover:border-red-300 hover:bg-red-50 hover:text-red-800`}>
                  Delete
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="mt-2 rounded bg-red-50 px-2 py-1.5 text-sm text-red-800">
          {error}
        </p>
      )}
    </main>
  );
}
