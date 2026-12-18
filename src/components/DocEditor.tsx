"use client";

import Highlight from "@tiptap/extension-highlight";
import Image from "@tiptap/extension-image";
import { Mathematics } from "@tiptap/extension-mathematics";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import { TableKit } from "@tiptap/extension-table";
import TextAlign from "@tiptap/extension-text-align";
import { TextStyleKit } from "@tiptap/extension-text-style";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { PaginationPlus } from "tiptap-pagination-plus";
import type { PageNumbering } from "@/lib/db";
import { citation, mergeBlocks, text, type CitationAttrs, type Node } from "@/lib/doc/tiptap";
import { Citation } from "./citations";
import { Ribbon } from "./Ribbon";
import { PAPER_MM, type DocumentState, type PageSetup } from "./types";

export { type PageNumbering };

export interface DocSave {
  did: string;
  title: string;
  contentJson: unknown;
}

/** What the agent panel can do with one chapter. */
export interface EditorHandle {
  did: string;
  /** The selected text, or the sentence around the cursor, and where a citation for it belongs. */
  claim: () => { text: string; insertAt: number } | null;
  /** Insert generated blocks: under the headings the chapter already has, otherwise after the block that holds the cursor. */
  insertBlocks: (
    nodes: Node[],
    options?: {
      /** Stand-in titles of the template, which a real title replaces. */
      placeholders?: string[];
      /** Headings to take out where nothing stands under them. */
      unused?: string[];
      /** Leave the keyboard focus where it is (the author may be typing the next message). */
      quiet?: boolean;
    },
  ) => void;
  /** The blocks of the chapter as they are now. */
  blocks: () => Node[];
  /** Insert citation chips at a position returned by `claim`. */
  insertCitations: (at: number, cites: CitationAttrs[], quiet?: boolean) => void;
}

/** Where the reader is: the chapter and the index of the heading at the top of the view. */
export interface Position {
  did: string;
  heading: number | null;
}

/** `Position.did` while the reference list is at the top of the view. */
export const REFERENCES = "references";

const LEAF = "￼";
const HEADINGS = ":scope .sheet-content > h1, :scope .sheet-content > h2, :scope .sheet-content > h3";

function claimAt(editor: Editor): { text: string; insertAt: number } | null {
  const { from, to, empty, $from } = editor.state.selection;
  if (!empty) {
    const selected = editor.state.doc.textBetween(from, to, " ", "").trim();
    return selected ? { text: selected, insertAt: to } : null;
  }
  if (!$from.parent.isTextblock) return null;
  // Leaf nodes (existing citations) count as one character so offsets match positions.
  const block = $from.parent.textBetween(0, $from.parent.content.size, undefined, LEAF);
  const offset = $from.parentOffset;
  const sentences = block.match(/[^.!?]+[.!?]*["')\]]*\s*/g) ?? [block];
  let start = 0;
  for (const sentence of sentences) {
    const end = start + sentence.length;
    if (offset <= end || sentence === sentences[sentences.length - 1]) {
      const clean = sentence.replaceAll(LEAF, "").trim();
      if (!clean) return null;
      const body = sentence.replace(/\s+$/, "");
      const tail = body.match(/[.!?]+["')\]]*$/)?.[0].length ?? 0;
      return { text: clean, insertAt: $from.start() + start + body.length - tail };
    }
    start = end;
  }
  return null;
}

function handleFor(did: string, editor: Editor): EditorHandle {
  return {
    did,
    claim: () => claimAt(editor),
    blocks: () => (editor.getJSON().content ?? []) as Node[],
    insertBlocks: (nodes, options = {}) => {
      if (!nodes.length && !options.unused?.length) return;
      const chain = () => (options.quiet ? editor.chain() : editor.chain().focus());
      const { $to } = editor.state.selection;
      const onEmpty = $to.depth === 1 && $to.parent.type.name === "paragraph" && $to.parent.content.size === 0;
      // Text for headings the chapter already has (a template outline) is filed under them, not added as a second copy.
      const current = (editor.getJSON().content ?? []) as Node[];
      const merged = mergeBlocks(current, nodes, $to.depth >= 1 ? $to.index(0) + (onEmpty ? 0 : 1) : current.length, options.placeholders, options.unused);
      if (merged) {
        chain().insertContentAt({ from: 0, to: editor.state.doc.content.size }, merged).run();
        return;
      }
      if (!nodes.length) return;
      if (options.quiet) {
        // Nobody chose a place for it: a section the chapter does not have yet goes to its end.
        chain().insertContentAt(editor.state.doc.content.size, nodes).run();
        return;
      }
      if (onEmpty) {
        // An empty paragraph is a placeholder: the new text takes its place.
        chain().insertContentAt({ from: $to.before(1), to: $to.after(1) }, nodes).run();
        return;
      }
      const at = $to.depth >= 1 ? $to.after(1) : editor.state.doc.content.size;
      chain().insertContentAt(at, nodes).run();
    },
    insertCitations: (at, cites, quiet) => {
      const pos = Math.min(at, editor.state.doc.content.size);
      const nodes: Node[] = [];
      for (const c of cites) nodes.push(text(" "), citation(c));
      (quiet ? editor.chain() : editor.chain().focus()).insertContentAt(pos, nodes).run();
    },
  };
}

const MM = 96 / 25.4;

/** Ask for the LaTeX of a formula; null when cancelled. */
export function askLatex(current = ""): string | null {
  const value = window.prompt("Formula in LaTeX, for example  \\frac{a}{b}  or  x_i^2  or  \\sum_{i=1}^{n} x_i", current);
  return value === null ? null : value.trim();
}

/** Real pages for one sheet: paper size, margins and the page number in the footer. Shared by the chapters and the reference list. */
export function pagination(pageSetup: PageSetup) {
  const [w, h] = PAPER_MM[pageSetup.size];
  const portrait = pageSetup.orientation === "portrait";
  const margin = Math.round(pageSetup.margin * 10 * MM);
  return PaginationPlus.configure({
    pageWidth: Math.round((portrait ? w : h) * MM),
    pageHeight: Math.round((portrait ? h : w) * MM),
    // Header = marginTop + contentMarginTop, footer = marginBottom + contentMarginBottom + one
    // 24px line for the page number. Both must add up to the page margin, so a page holds
    // exactly as much text here as in the print view and the PDF.
    marginTop: Math.max(0, margin - 30),
    marginBottom: Math.max(0, margin - 54),
    marginLeft: margin,
    marginRight: margin,
    contentMarginTop: 30,
    contentMarginBottom: 30,
    pageGap: 20,
    pageGapBorderColor: "#d4d4d4",
    pageBreakBackground: "#ebebeb",
    headerLeft: "",
    headerRight: "",
    footerLeft: "",
    footerRight: "{page}",
  });
}

const NUMBERING_LABEL: Record<PageNumbering, string> = { none: "No page numbers", roman: "i, ii, iii", arabic: "1, 2, 3" };

/** One chapter: its own editor, laid out as real pages inside the continuous document. */
function ChapterSheet(props: {
  document: DocumentState;
  pageSetup: PageSetup;
  /** True when this chapter starts a new run of page numbers (its numbering differs from the chapter before). */
  restart: boolean;
  onSave: (doc: DocSave) => void;
  onNumbering: (did: string, numbering: PageNumbering) => void;
  onEditor: (did: string, editor: Editor | null) => void;
  onFocus: (did: string) => void;
  onChange: (saved: boolean) => void;
}) {
  const { document, pageSetup, onEditor, onFocus, onChange } = props;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveRef = useRef(props.onSave);
  useEffect(() => {
    saveRef.current = props.onSave;
  }, [props.onSave]);

  const editor = useEditor({
    extensions: [
      StarterKit,
      TextStyleKit,
      Highlight.configure({ multicolor: true }),
      // No default alignment: the sheet's CSS justifies paragraphs and centres chapter titles.
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      // Columns are equal on the paginated sheet (see globals.css), so there is nothing to drag.
      TableKit.configure({ table: { resizable: false } }),
      Image,
      Superscript,
      Subscript,
      Mathematics.configure({ katexOptions: { throwOnError: false } }),
      Citation,
      // Real pages: content flows from page to page, each with its number in the footer.
      pagination(pageSetup),
    ],
    content: document.contentJson as object,
    immediatelyRender: false,
    editorProps: {
      attributes: { class: "sheet-content", spellcheck: "true" },
      // Click a formula to edit its LaTeX.
      handleClickOn: (view, _pos, node, nodePos) => {
        if (node.type.name !== "inlineMath" && node.type.name !== "blockMath") return false;
        const latex = askLatex(String(node.attrs.latex ?? ""));
        if (latex) view.dispatch(view.state.tr.setNodeMarkup(nodePos, undefined, { ...node.attrs, latex }));
        return true;
      },
    },
    onTransaction: () => onChange(true),
    onFocus: () => onFocus(document.did),
    onUpdate: ({ editor: e }) => {
      onChange(false);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        saveRef.current({ did: document.did, title: document.title, contentJson: e.getJSON() });
        onChange(true);
      }, 700);
    },
  });

  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  useEffect(() => {
    onEditor(document.did, editor);
    return () => onEditor(document.did, null);
  }, [editor, document.did, onEditor]);

  return (
    <section
      data-did={document.did}
      aria-label={document.title}
      className={`sheet num-${document.numbering} ${props.restart ? "num-restart" : ""} mx-auto mb-6 w-fit scroll-mt-4`}
    >
      <div className="mb-1 flex items-center justify-between gap-3 text-[11px] text-neutral-500">
        <span className="truncate font-medium uppercase tracking-wide">{document.title}</span>
        <label className="flex shrink-0 items-center gap-1" title="How the pages of this chapter are numbered. Numbering continues from the chapter before when both use the same style.">
          Page numbers
          <select
            value={document.numbering}
            onChange={(e) => props.onNumbering(document.did, e.target.value as PageNumbering)}
            className="h-5 rounded border border-neutral-300 bg-white px-0.5 text-[11px] text-neutral-800"
          >
            {(["none", "roman", "arabic"] as const).map((n) => (
              <option key={n} value={n}>
                {NUMBERING_LABEL[n]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="bg-white shadow-[0_1px_4px_rgba(0,0,0,0.25)]">
        <EditorContent editor={editor} />
      </div>
    </section>
  );
}

/**
 * The whole document in one scroll: every chapter is a sheet, one after the
 * other. The toolbar acts on the chapter that has the cursor, and the outline
 * in the explorer follows the scroll position.
 */
export function DocEditor(props: {
  documents: DocumentState[];
  pageSetup: PageSetup;
  /** Level 1 headings are shown as typed instead of in capitals (set by the template). */
  plainTitle?: boolean;
  /** Scroll to a chapter or heading, or to the reference list (`refs`: true, or the source id of one entry); `n` changes on every request. */
  jump: (Position & { n: number; refs?: string | true }) | null;
  /** The generated reference list, shown as the last sheet. */
  references: React.ReactNode;
  onPageSetup: (next: PageSetup) => void;
  onSave: (doc: DocSave) => void;
  onNumbering: (did: string, numbering: PageNumbering) => void;
  onHandle: (did: string, handle: EditorHandle | null) => void;
  /** Called when the chapter with the cursor, or the heading in view, changes. */
  onPosition: (position: Position, reason: "scroll" | "focus") => void;
  onCite: () => void;
}) {
  const { documents, pageSetup, jump, onPageSetup, onSave, onNumbering, onHandle, onPosition, onCite } = props;
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [editors, setEditors] = useState<Record<string, Editor>>({});
  const [focused, setFocused] = useState<string | null>(null);
  const [saved, setSaved] = useState(true);
  const [zoom, setZoom] = useState(100);
  const [showRibbon, setShowRibbon] = useState(true);
  const scroller = useRef<HTMLDivElement | null>(null);
  const last = useRef("");

  const onEditor = useCallback(
    (did: string, editor: Editor | null) => {
      setEditors((all) => {
        if (editor) return all[did] === editor ? all : { ...all, [did]: editor };
        if (!(did in all)) return all;
        const next = { ...all };
        delete next[did];
        return next;
      });
      onHandle(did, editor ? handleFor(did, editor) : null);
    },
    [onHandle],
  );

  const onFocus = useCallback(
    (did: string) => {
      setFocused(did);
      onPosition({ did, heading: null }, "focus");
    },
    [onPosition],
  );

  const onChange = useCallback((isSaved: boolean) => {
    setSaved(isSaved);
    rerender();
  }, []);

  // Scroll spy: report the last heading that has passed the top of the view.
  const spy = useCallback(() => {
    const root = scroller.current;
    if (!root) return;
    const line = root.getBoundingClientRect().top + 96;
    let found: Position | null = null;
    for (const sheet of root.querySelectorAll<HTMLElement>("[data-did], [data-refs]")) {
      if (found && sheet.getBoundingClientRect().top > line) break;
      const did = sheet.dataset.did ?? REFERENCES;
      let heading: number | null = null;
      sheet.querySelectorAll(HEADINGS).forEach((h, i) => {
        if (h.getBoundingClientRect().top <= line) heading = i;
      });
      found = { did, heading };
    }
    if (!found) return;
    const key = `${found.did}:${found.heading}`;
    if (key === last.current) return;
    last.current = key;
    onPosition(found, "scroll");
  }, [onPosition]);

  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(spy);
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      root.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [spy]);

  // Jump to a chapter or heading. Editors mount a moment after the sheets, so retry briefly.
  useEffect(() => {
    if (!jump) return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const go = () => {
      const root = scroller.current;
      const sheet = root?.querySelector<HTMLElement>(jump.refs ? "[data-refs]" : `[data-did="${jump.did}"]`);
      const entry = typeof jump.refs === "string" ? sheet?.querySelector<HTMLElement>(`[data-ref-sid="${jump.refs}"]`) : null;
      const target = jump.refs ? (entry ?? sheet) : jump.heading === null ? sheet : sheet?.querySelectorAll<HTMLElement>(HEADINGS)[jump.heading];
      if (target && (entry || typeof jump.refs !== "string" || tries > 4)) {
        // Mark the entry a citation in the text led to.
        root?.querySelectorAll(".reference-entry.is-marked").forEach((e) => e.classList.remove("is-marked"));
        entry?.classList.add("is-marked");
        target.scrollIntoView({ block: entry ? "center" : "start", behavior: tries ? "auto" : "smooth" });
        return;
      }
      if (++tries < 12) timer = setTimeout(go, 80);
    };
    go();
    return () => clearTimeout(timer);
  }, [jump]);

  // Page geometry is fixed when an editor is created, so a new page setup re-creates the sheets.
  const setupKey = `${pageSetup.size}-${pageSetup.orientation}-${pageSetup.margin}`;
  const active = (focused && editors[focused]) || editors[documents[0]?.did] || null;
  const words = Object.values(editors).reduce((n, e) => n + e.getText().trim().split(/\s+/).filter(Boolean).length, 0);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Ribbon
        editor={active}
        collapsed={!showRibbon}
        onToggle={() => setShowRibbon((v) => !v)}
        pageSetup={pageSetup}
        onPageSetup={onPageSetup}
        onCite={onCite}
      />
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto bg-[#ebebeb] px-6 pt-5">
        <div className={`sheets ${props.plainTitle ? "plain-title" : ""}`} style={{ zoom: zoom / 100 }}>
          {documents.map((d, i) => (
            <ChapterSheet
              key={`${d.did}-${setupKey}`}
              document={d}
              pageSetup={pageSetup}
              restart={i === 0 || documents[i - 1].numbering !== d.numbering}
              onSave={onSave}
              onNumbering={onNumbering}
              onEditor={onEditor}
              onFocus={onFocus}
              onChange={onChange}
            />
          ))}
          {props.references}
        </div>
      </div>
      <div className="flex h-7 shrink-0 items-center gap-4 border-t border-neutral-300 bg-[#fafafa] px-3 text-xs text-neutral-600">
        <span>
          {documents.length} chapter{documents.length === 1 ? "" : "s"}
        </span>
        <span>{words.toLocaleString("en-US")} words</span>
        <span>
          {pageSetup.size} {pageSetup.orientation}, {pageSetup.margin} cm margins
        </span>
        <span className="ml-auto">{saved ? "All changes saved" : "Saving…"}</span>
        <label className="flex items-center gap-1">
          Zoom
          <select value={zoom} onChange={(e) => setZoom(Number(e.target.value))} className="h-5 rounded border border-neutral-300 bg-white px-0.5 text-xs">
            {[50, 75, 90, 100, 110, 125, 150, 200].map((z) => (
              <option key={z} value={z}>
                {z}%
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}
