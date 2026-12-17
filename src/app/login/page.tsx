"use client";

import { useState } from "react";

type Mode = "login" | "register";

const COPY: Record<Mode, { title: string; submit: string; other: string; switchTo: string }> = {
  login: { title: "Sign in", submit: "Sign in", other: "No account yet?", switchTo: "Create one" },
  register: { title: "Create an account", submit: "Create account", other: "Already have an account?", switchTo: "Sign in" },
};

export default function LoginPage() {
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copy = COPY[mode];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/auth/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      // A full page load on purpose: the next page must start from the new session.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      if (res.ok) return window.location.assign("/");
      setError((await res.json().catch(() => null))?.error ?? "The request failed.");
    } catch {
      setError("Could not reach the server.");
    }
    setBusy(false);
  }

  const field = "rounded border border-neutral-300 px-2 py-1.5 text-sm font-normal text-neutral-900 focus:border-[#171717] focus:outline-none";

  return (
    <main className="mx-auto w-full max-w-sm px-6 py-24 text-neutral-900">
      <h1 className="flex items-center gap-2.5 text-2xl font-semibold">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icon.svg" alt="" width={28} height={28} />
        Academic IDE
      </h1>
      <p role="note" className="mt-6 rounded border border-amber-300 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
        <strong className="font-semibold">This is a demo.</strong> It may be reset and your documents removed without
        notice, so keep a copy of anything important. There is no password reset: a forgotten password cannot be
        recovered.
      </p>
      <form onSubmit={submit} className="mt-4 flex flex-col gap-3 rounded border border-neutral-200 bg-white p-4">
        <h2 className="text-sm font-semibold">{copy.title}</h2>
        <label className="flex flex-col gap-1 text-xs font-medium text-neutral-600">
          Email
          <input
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={field}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-neutral-600">
          Password
          <input
            type="password"
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            required
            minLength={mode === "register" ? 8 : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={field}
          />
          {mode === "register" && <span className="font-normal text-neutral-500">At least 8 characters.</span>}
        </label>
        {error && (
          <p role="alert" className="text-xs text-red-700">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy}
          className="rounded bg-[#171717] px-4 py-1.5 text-sm font-medium text-white hover:bg-[#000000] disabled:opacity-50"
        >
          {copy.submit}
        </button>
      </form>
      <p className="mt-4 text-sm text-neutral-600">
        {copy.other}{" "}
        <button
          type="button"
          onClick={() => {
            setMode(mode === "login" ? "register" : "login");
            setError(null);
          }}
          className="font-medium text-neutral-900 underline underline-offset-2"
        >
          {copy.switchTo}
        </button>
      </p>
    </main>
  );
}
