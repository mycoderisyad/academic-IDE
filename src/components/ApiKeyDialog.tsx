"use client";

import { Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { readKey, saveKey } from "./apiKey";

/** Enter, replace or remove the author's own SubQ API key. */
export function ApiKeyDialog(props: { serverKey: boolean; onClose: () => void }) {
  const { serverKey, onClose } = props;
  const [saved] = useState(readKey);
  const [value, setValue] = useState(saved);
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const store = (key: string) => {
    if (saveKey(key)) onClose();
    else setError("This browser refused to store the key. Allow site data for this page and try again.");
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
          if (value.trim()) store(value);
        }}
      >
        <header className="flex items-center justify-between border-b border-neutral-200 px-4 py-3">
          <h2 id="api-key-title" className="text-sm font-semibold text-neutral-900">
            SubQ API key
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded px-2 text-lg leading-none text-neutral-500 hover:bg-neutral-100">
            ×
          </button>
        </header>

        <div className="px-4 py-3 text-sm text-neutral-700">
          <p className="text-xs leading-5 text-neutral-600">
            The agents run on SubQ Savant with your own key. Create one at{" "}
            <a href="https://console.subq.ai/api-keys" target="_blank" rel="noreferrer" className="text-neutral-900 underline">
              console.subq.ai/api-keys
            </a>
            .{serverKey && " This server also has a key of its own, used when you save none."}
          </p>
          <label htmlFor="api-key-input" className="mt-3 block text-xs font-medium text-neutral-600">
            API key
          </label>
          <div className="mt-1 flex gap-1.5">
            <input
              id="api-key-input"
              ref={input}
              type={visible ? "text" : "password"}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              className="w-full rounded border border-neutral-300 px-2 py-1.5 font-mono text-sm text-neutral-900 focus:border-[#171717] focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setVisible((v) => !v)}
              title={visible ? "Hide the key" : "Show the key"}
              aria-label={visible ? "Hide the key" : "Show the key"}
              aria-pressed={visible}
              className="rounded border border-neutral-300 px-2 text-neutral-700 hover:bg-neutral-100"
            >
              {visible ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
            </button>
          </div>
          <p className="mt-2 text-xs leading-5 text-neutral-600">
            The key is stored only in this browser. It is sent with each agent request and passed on to SubQ; it is never
            saved in a project or on the server.
          </p>
          {error && (
            <p role="alert" className="mt-2 rounded bg-red-50 px-2 py-1.5 text-xs text-red-800">
              {error}
            </p>
          )}
        </div>

        <footer className="flex items-center gap-2 border-t border-neutral-200 px-4 py-2.5">
          {saved && (
            <button type="button" onClick={() => store("")} className="rounded px-2 py-1.5 text-sm text-red-700 hover:bg-red-50">
              Remove key
            </button>
          )}
          <button type="button" onClick={onClose} className="ml-auto rounded border border-neutral-300 px-3 py-1.5 text-sm text-neutral-800 hover:bg-neutral-100">
            Cancel
          </button>
          <button
            type="submit"
            disabled={!value.trim() || value.trim() === saved}
            className="rounded bg-[#171717] px-3 py-1.5 text-sm font-medium text-white hover:bg-black disabled:opacity-40"
          >
            Save key
          </button>
        </footer>
      </form>
    </div>
  );
}
