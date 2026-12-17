"use client";

import type { PointerEvent as ReactPointerEvent } from "react";

/**
 * Follow a drag that starts on a handle. `onMove` gets the distance from the
 * starting point along the axis, in pixels, until the pointer is released.
 */
export function startDrag(event: ReactPointerEvent, axis: "x" | "y", onMove: (delta: number) => void, onEnd?: () => void): void {
  event.preventDefault();
  const origin = axis === "x" ? event.clientX : event.clientY;
  const { cursor, userSelect } = document.body.style;
  // Keep the resize cursor and stop text from being selected while the pointer is off the handle.
  document.body.style.cursor = axis === "x" ? "col-resize" : "row-resize";
  document.body.style.userSelect = "none";
  const move = (e: PointerEvent) => onMove((axis === "x" ? e.clientX : e.clientY) - origin);
  const end = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    document.body.style.cursor = cursor;
    document.body.style.userSelect = userSelect;
    onEnd?.();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
}

export const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));
