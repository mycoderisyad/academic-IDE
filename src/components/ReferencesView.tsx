"use client";

import { mergeAttributes, Node } from "@tiptap/core";
import TextAlign from "@tiptap/extension-text-align";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useEffect, useMemo, useRef } from "react";
import { CITATION_STYLES, type CitationStyle, type Entry } from "@/lib/citations/format";
import type { PageNumbering } from "@/lib/db";
import { pagination } from "./DocEditor";
import type { PageSetup } from "./types";

export function EntryText({ entry }: { entry: Entry }) {
  const at = entry.italic ? entry.text.indexOf(entry.italic) : -1;
  if (at < 0 || !entry.italic) return <>{entry.text}</>;
  return (
    <>
      {entry.text.slice(0, at)}
      <i>{entry.italic}</i>
      {entry.text.slice(at + entry.italic.length)}
    </>
  );
}

/** One entry of the reference list: a hanging-indent paragraph that knows its source. */
const ReferenceEntry = Node.create({
  name: "referenceEntry",
  group: "block",
  content: "inline*",
  addAttributes() {
    return { sid: { default: "", renderHTML: (attrs) => ({ "data-ref-sid": attrs.sid }) } };
  },
  parseHTML() {
    return [{ tag: "p[data-ref-sid]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["p", mergeAttributes(HTMLAttributes, { class: "reference-entry", title: "Open this source" }), 0];
  },
});

function entryNode(entry: Entry) {
  const at = entry.italic ? entry.text.indexOf(entry.italic) : -1;
  const parts =
    at < 0 || !entry.italic
      ? [{ text: entry.text, italic: false }]
      : [
          { text: entry.text.slice(0, at), italic: false },
          { text: entry.italic, italic: true },
          { text: entry.text.slice(at + entry.italic.length), italic: false },
        ];
  return {
    type: "referenceEntry",
    attrs: { sid: entry.sid },
    content: parts.filter((p) => p.text).map((p) => ({ type: "text", text: p.text, ...(p.italic ? { marks: [{ type: "italic" }] } : {}) })),
  };
}

const EMPTY = "No citations yet. Ask the Writer for a section, or use “Cite this sentence” on a sentence you wrote.";

/**
 * The reference list as the last pages of the document, generated from the
 * citations in the chapters. Nothing here is typed by hand. It is laid out by
 * the same page engine as the chapters, so paper size, margins and page
 * numbers carry on. A citation in the text leads here; an entry here leads to
 * the source.
 */
export function ReferencesSheet(props: {
  title: string;
  style: CitationStyle;
  entries: Entry[];
  pageSetup: PageSetup;
  /** Page numbering of the last chapter, which this list continues. */
  numbering: PageNumbering;
  onOpenSource: (sid: string) => void;
}) {
  const { entries, onOpenSource } = props;
  const openRef = useRef(onOpenSource);
  useEffect(() => {
    openRef.current = onOpenSource;
  }, [onOpenSource]);

  const content = useMemo(
    () => ({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: props.title }] },
        ...(entries.length
          ? entries.map(entryNode)
          : [{ type: "paragraph", attrs: { textAlign: "center" }, content: [{ type: "text", text: EMPTY }] }]),
      ],
    }),
    [entries, props.title],
  );

  const editor = useEditor({
    extensions: [StarterKit, TextAlign.configure({ types: ["heading", "paragraph"] }), ReferenceEntry, pagination(props.pageSetup)],
    content,
    editable: false,
    immediatelyRender: false,
    editorProps: {
      attributes: { class: "sheet-content" },
      handleClickOn: (_view, _pos, node) => {
        if (node.type.name !== "referenceEntry") return false;
        openRef.current(String(node.attrs.sid));
        return true;
      },
    },
  });

  useEffect(() => {
    if (editor && JSON.stringify(editor.getJSON()) !== JSON.stringify(content)) editor.commands.setContent(content);
  }, [editor, content]);

  return (
    <section data-refs aria-label={props.title} className={`sheet num-${props.numbering} mx-auto mb-6 w-fit scroll-mt-4`}>
      <div className="mb-1 flex items-center justify-between gap-3 text-[11px] text-neutral-500">
        <span className="truncate font-medium uppercase tracking-wide">{props.title}</span>
        <span className="shrink-0" title="Built automatically from the citations in your chapters. Change the style in the top bar and every citation and this list update together. Click an entry to open its source.">
          Generated · {CITATION_STYLES.find((s) => s.id === props.style)?.label}
        </span>
      </div>
      <div className="bg-white shadow-[0_1px_4px_rgba(0,0,0,0.25)]">
        <EditorContent editor={editor} />
      </div>
    </section>
  );
}
