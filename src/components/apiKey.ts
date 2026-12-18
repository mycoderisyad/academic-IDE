"use client";

import { useSyncExternalStore } from "react";
import { FIRECRAWL_KEY_HEADER, SAVANT_KEY_HEADER, SCITE_KEY_HEADER, SCITE_PLAN_HEADER } from "@/lib/savant/key";

/**
 * The author's API keys, kept in this browser's localStorage and nowhere
 * else. They are sent in headers on agent requests and never saved by the
 * server. Only the SubQ key is needed; the others add to what Savant can do.
 */

export type KeyName = "subq" | "firecrawl" | "scite";

const KEYS: Record<KeyName, { storage: string; header: string }> = {
  subq: { storage: "academic-ide:subq-key", header: SAVANT_KEY_HEADER },
  firecrawl: { storage: "academic-ide:firecrawl-key", header: FIRECRAWL_KEY_HEADER },
  scite: { storage: "academic-ide:scite-key", header: SCITE_KEY_HEADER },
};

/** Whether the saved Scite key belongs to a plan with the paid API. Kept next to the key. */
const SCITE_PLAN = "academic-ide:scite-plan";

export type ScitePlan = "free" | "paid";

export function readScitePlan(): ScitePlan {
  try {
    return window.localStorage.getItem(SCITE_PLAN) === "paid" ? "paid" : "free";
  } catch {
    return "free";
  }
}

export function saveScitePlan(plan: ScitePlan): boolean {
  try {
    if (plan === "paid") window.localStorage.setItem(SCITE_PLAN, "paid");
    else window.localStorage.removeItem(SCITE_PLAN);
  } catch {
    return false;
  }
  return true;
}

const listeners = new Set<() => void>();

export function readKey(name: KeyName = "subq"): string {
  try {
    return window.localStorage.getItem(KEYS[name].storage) ?? "";
  } catch {
    // Storage is blocked (private mode, strict settings): behave as if no key is saved.
    return "";
  }
}

/** Save a key, or remove it when `key` is empty. False when the browser refuses to store it. */
export function saveKey(key: string, name: KeyName = "subq"): boolean {
  try {
    const value = key.trim();
    if (value) window.localStorage.setItem(KEYS[name].storage, value);
    else window.localStorage.removeItem(KEYS[name].storage);
  } catch {
    return false;
  }
  listeners.forEach((notify) => notify());
  return true;
}

/** Headers to add to every request that may reach Savant or look for sources. */
export function keyHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const name of Object.keys(KEYS) as KeyName[]) {
    const key = readKey(name);
    if (key) headers[KEYS[name].header] = key;
  }
  if (headers[SCITE_KEY_HEADER] && readScitePlan() === "paid") headers[SCITE_PLAN_HEADER] = "paid";
  return headers;
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  // Another tab saved or removed the key.
  window.addEventListener("storage", notify);
  return () => {
    listeners.delete(notify);
    window.removeEventListener("storage", notify);
  };
}

/** The saved SubQ key, re-rendering when it changes. Empty on the server and before a key is saved. */
export function useStoredKey(): string {
  return useSyncExternalStore(subscribe, readKey, () => "");
}
