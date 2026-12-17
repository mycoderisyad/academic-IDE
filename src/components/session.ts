"use client";

import { AUTH_HEADER } from "@/lib/authHeader";

/** True when the response says nobody is signed in; the browser is then sent to the sign-in page. */
export function leaveIfSignedOut(res: Response): boolean {
  if (res.status !== 401 || !res.headers.has(AUTH_HEADER)) return false;
  // A full page load on purpose: it drops every piece of client state of the signed-out session.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign("/login");
  return true;
}

export async function signOut(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST" }).catch(() => null);
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign("/login");
}
