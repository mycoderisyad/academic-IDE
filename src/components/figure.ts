"use client";

import { drawFigure, figureText, type FigureSpec } from "@/lib/doc/figure";
import type { Picture } from "@/lib/doc/tiptap";

/** A figure as an image address, for showing it in the panel. */
export function figureDataUrl(spec: FigureSpec): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawFigure(spec).svg)}`;
}

/**
 * Draw a figure and turn it into a PNG at twice its size, so it stays sharp
 * in print and can be placed in a Word file. When the browser cannot do
 * that, the drawing itself is used.
 */
export async function figurePicture(spec: FigureSpec): Promise<Picture> {
  const { width, height } = drawFigure(spec);
  // Shown at three quarters of its drawn size: half a page wide on A4 or Letter.
  const shown = { width: Math.round(width * 0.75), height: Math.round(height * 0.75), alt: figureText(spec) };
  const fallback = { src: figureDataUrl(spec), ...shown };
  try {
    const image = new Image();
    image.src = fallback.src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width * 2;
    canvas.height = height * 2;
    const ctx = canvas.getContext("2d");
    if (!ctx) return fallback;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return { src: canvas.toDataURL("image/png"), ...shown };
  } catch {
    return fallback;
  }
}
