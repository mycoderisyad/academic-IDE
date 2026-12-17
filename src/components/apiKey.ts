"use client";

import { useSyncExternalStore } from "react";
import { SAVANT_KEY_HEADER } from "@/lib/savant/key";

/**
 * The author's SubQ key, kept in this browser's localStorage and nowhere else.
 * It is sent in a header on agent requests and never saved by the server.
 */

const STORAGE = "academic-ide:subq-key";
const listeners = new Set<() => void>();

export function readKey(): string {
  try {
    return window.localStorage.getItem(STORAGE) ?? "";
  } catch {
    // Storage is blocked (private mode, strict settings): behave as if no key is saved.
    return "";
  }
}

/** Save the key, or remove it when `key` is empty. False when the browser refuses to store it. */
export function saveKey(key: string): boolean {
  try {
    const value = key.trim();
    if (value) window.localStorage.setItem(STORAGE, value);
    else window.localStorage.removeItem(STORAGE);
  } catch {
    return false;
  }
  listeners.forEach((notify) => notify());
  return true;
}

/** Header to add to every request that may reach Savant. */
export function keyHeaders(): Record<string, string> {
  const key = readKey();
  return key ? { [SAVANT_KEY_HEADER]: key } : {};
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

/** The saved key, re-rendering when it changes. Empty on the server and before a key is saved. */
export function useStoredKey(): string {
  return useSyncExternalStore(subscribe, readKey, () => "");
}
