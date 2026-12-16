"use client";

import { mergeAttributes, Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { useSyncExternalStore } from "react";
import { inText, type CitationStyle, type CiteSource } from "@/lib/citations/format";
import type { CitationAttrs } from "@/lib/doc/tiptap";

/**
 * Everything a citation chip needs to draw itself: the chosen style, the
 * sources, and the IEEE numbering across the whole project. Kept in a small
 * external store so chips inside the editor update when the style changes,
 * without re-creating the editor.
 */
export interface CitationContext {
  style: CitationStyle;
  sources: Map<string, CiteSource>;
  numbers: Map<string, number>;
}

let context: CitationContext = { style: "apa", sources: new Map(), numbers: new Map() };
let openEvidence: (attrs: CitationAttrs) => void = () => {};
const listeners = new Set<() => void>();

export function setCitationContext(next: CitationContext, onOpen: (attrs: CitationAttrs) => void): void {
  context = next;
  openEvidence = onOpen;
  listeners.forEach((l) => l());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const snapshot = () => context;

export function citationLabel(ctx: CitationContext, sid: string): string {
  const source = ctx.sources.get(sid);
  return source ? inText(ctx.style, [source], ctx.numbers) : `(missing source ${sid})`;
}

function CitationChip({ node, selected }: NodeViewProps) {
  const ctx = useSyncExternalStore(subscribe, snapshot, snapshot);
  const attrs = node.attrs as CitationAttrs;
  const source = ctx.sources.get(attrs.sid);
  return (
    <NodeViewWrapper
      as="span"
      className={`cite-chip${selected ? " is-selected" : ""}${source ? "" : " is-missing"}`}
      title={`${source?.title ?? "Source removed"}\n\nEvidence: “${attrs.quote}”\n\nClick to go to this source in the reference list.`}
      onClick={() => source && openEvidence(attrs)}
    >
      {citationLabel(ctx, attrs.sid)}
    </NodeViewWrapper>
  );
}

/** Inline citation: stores the source id and the exact passage it rests on. */
export const Citation = Node.create({
  name: "citation",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      sid: { default: "" },
      quote: { default: "" },
      start: { default: 0 },
      end: { default: 0 },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-cite]" }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes, { "data-cite": node.attrs.sid }), `[[cite:${node.attrs.sid}]]`];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CitationChip, { as: "span", className: "cite-node" });
  },
});
