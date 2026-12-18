"use client";

import { Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { readKey, readScitePlan, saveKey, saveScitePlan, type KeyName, type ScitePlan } from "./apiKey";

const FIELDS: { name: KeyName; label: string; required: boolean; does: string; href: string; site: string }[] = [
  {
    name: "subq",
    label: "SubQ",
    required: true,
    does: "Runs every agent on SubQ Savant.",
    href: "https://console.subq.ai/api-keys",
    site: "console.subq.ai/api-keys",
  },
  {
    name: "firecrawl",
    label: "Firecrawl",
    required: false,
    does: "Reads article pages and PDFs that refuse a plain download, so more of the works Savant finds can be added as sources.",
    href: "https://www.firecrawl.dev",
    site: "firecrawl.dev",
  },
  {
    name: "scite",
    label: "Scite",
    required: false,
    does: "Without a key Savant already sees how often a work is supported or contradicted by later papers; that data is public and free.",
    href: "https://scite.ai/users/me/api",
    site: "scite.ai",
  },
];

const read = () => Object.fromEntries(FIELDS.map((f) => [f.name, readKey(f.name)])) as Record<KeyName, string>;

/** Enter, replace or remove the author's own API keys: SubQ is needed, the others are optional. */
export function ApiKeyDialog(props: { serverKey: boolean; onClose: () => void }) {
  const { serverKey, onClose } = props;
  const [saved] = useState(read);
  const [values, setValues] = useState(saved);
  const [savedPlan] = useState(readScitePlan);
  const [plan, setPlan] = useState<ScitePlan>(savedPlan);
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const changed = FIELDS.some((f) => values[f.name].trim() !== saved[f.name]) || plan !== savedPlan;
  // The agents cannot run without a SubQ key, unless the server has its own.
  const missing = !values.subq.trim() && !serverKey;

  const store = () => {
    if (saveScitePlan(values.scite.trim() ? plan : "free") && FIELDS.every((f) => saveKey(values[f.name], f.name))) onClose();
    else setError("This browser refused to store the keys. Allow site data for this page and try again.");
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="api-key-title"
        className="w-full max-w-md rounded-lg bg-white shadow-xl"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed && !missing) store();
        }}
      >
        <header className="flex items-center justify-between border-b border-neutral-200 px-4 py-3">
          <h2 id="api-key-title" className="text-sm font-semibold text-neutral-900">
            API keys
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded px-2 text-lg leading-none text-neutral-500 hover:bg-neutral-100">
            ×
          </button>
        </header>

        <div className="space-y-3 px-4 py-3 text-sm text-neutral-700">
          {FIELDS.map((f, i) => (
            <div key={f.name}>
              <div className="flex items-baseline gap-2">
                <label htmlFor={`api-key-${f.name}`} className="text-xs font-medium text-neutral-900">
                  {f.label}
                </label>
                <span className="text-[11px] text-neutral-500">{f.required ? (serverKey ? "Optional here" : "Required") : "Optional"}</span>
                <a href={f.href} target="_blank" rel="noreferrer" className="ml-auto text-[11px] text-neutral-600 underline hover:text-neutral-900">
                  {f.site}
                </a>
              </div>
              <div className="mt-1 flex gap-1.5">
                <input
                  id={`api-key-${f.name}`}
                  ref={i === 0 ? input : undefined}
                  type={visible ? "text" : "password"}
                  value={values[f.name]}
                  onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
                  autoComplete="off"
                  spellCheck={false}
                  aria-describedby={`api-key-${f.name}-does`}
                  className="w-full rounded border border-neutral-300 px-2 py-1.5 font-mono text-sm text-neutral-900 focus:border-[#171717] focus:outline-none"
                />
                {i === 0 && (
                  <button
                    type="button"
                    onClick={() => setVisible((v) => !v)}
                    title={visible ? "Hide the keys" : "Show the keys"}
                    aria-label={visible ? "Hide the keys" : "Show the keys"}
                    aria-pressed={visible}
                    className="rounded border border-neutral-300 px-2 text-neutral-700 hover:bg-neutral-100"
                  >
                    {visible ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
                  </button>
                )}
              </div>
              <p id={`api-key-${f.name}-does`} className="mt-1 text-xs leading-4 text-neutral-600">
                {f.does}
                {f.required && serverKey && " This server also has a key of its own, used when you save none."}
              </p>
              {f.name === "scite" && (
                <fieldset className="mt-1.5 space-y-1 text-xs leading-4 text-neutral-700" disabled={!values.scite.trim()}>
                  <legend className="sr-only">Scite plan</legend>
                  <label className="flex items-start gap-1.5">
                    <input type="radio" name="scite-plan" checked={plan === "free"} onChange={() => setPlan("free")} className="mt-0.5" />
                    <span>
                      <span className="font-medium text-neutral-900">Free</span>: citation tallies only. Uses none of your API calls.
                    </span>
                  </label>
                  <label className="flex items-start gap-1.5">
                    <input type="radio" name="scite-plan" checked={plan === "paid"} onChange={() => setPlan("paid")} className="mt-0.5" />
                    <span>
                      <span className="font-medium text-neutral-900">Paid API</span>: Savant can also search what papers say about a claim
                      (supporting or contrasting citation statements), find papers related to a source, and see retraction notices. Each
                      such search is one API call of your Scite plan.
                    </span>
                  </label>
                </fieldset>
              )}
            </div>
          ))}
          <p className="border-t border-neutral-200 pt-2 text-xs leading-5 text-neutral-600">
            Keys are stored only in this browser. They are sent with each agent request and passed on to the service they
            belong to; they are never saved in a project or on the server. Clear a field and save to remove that key.
          </p>
          {error && (
            <p role="alert" className="rounded bg-red-50 px-2 py-1.5 text-xs text-red-800">
              {error}
            </p>
          )}
        </div>

        <footer className="flex items-center gap-2 border-t border-neutral-200 px-4 py-2.5">
          <button type="button" onClick={onClose} className="ml-auto rounded border border-neutral-300 px-3 py-1.5 text-sm text-neutral-800 hover:bg-neutral-100">
            Cancel
          </button>
          <button
            type="submit"
            disabled={!changed || missing}
            className="rounded bg-[#171717] px-3 py-1.5 text-sm font-medium text-white hover:bg-black disabled:opacity-40"
          >
            Save keys
          </button>
        </footer>
      </form>
    </div>
  );
}
