"use client";

import type { Editor } from "@tiptap/react";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Baseline,
  Bold,
  ChevronDown,
  ChevronUp,
  Columns3,
  FileCog,
  Highlighter,
  ImagePlus,
  Italic,
  List,
  ListOrdered,
  Omega,
  Quote,
  Redo2,
  Rows3,
  SeparatorHorizontal,
  Sigma,
  Strikethrough,
  Subscript,
  Superscript,
  Table,
  TextQuote,
  Trash2,
  Underline,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { askLatex } from "./DocEditor";
import type { PageSetup } from "./types";

const FONTS = ["Times New Roman", "Arial", "Calibri", "Cambria", "Georgia", "Garamond", "Verdana", "Courier New"];
const SIZES = ["8", "9", "10", "11", "12", "14", "16", "18", "20", "24", "28", "36"];
const SPACING = ["1", "1.15", "1.5", "2", "2.5", "3"];

function Tool(props: { icon: LucideIcon; title: string; active?: boolean; disabled?: boolean; onClick: () => void }) {
  const Icon = props.icon;
  return (
    <button
      type="button"
      title={props.title}
      aria-label={props.title}
      aria-pressed={props.active}
      disabled={props.disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={props.onClick}
      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded text-neutral-800 hover:bg-neutral-200 disabled:opacity-30 ${
        props.active ? "bg-[#d9d9d9] hover:bg-[#cfcfcf]" : ""
      }`}
    >
      <Icon size={16} strokeWidth={2} aria-hidden />
    </button>
  );
}

const selectClass =
  "h-7 shrink-0 rounded border border-transparent bg-transparent px-1 text-[13px] text-neutral-800 hover:border-neutral-300 hover:bg-white focus:border-[#171717] focus:bg-white focus:outline-none";

const SYMBOLS: [string, string][] = [
  ["Greek", "α β γ δ ε θ λ μ π ρ σ τ φ χ ψ ω Δ Σ Ω"],
  ["Operators", "± × ÷ · √ ∑ ∏ ∫ ∂ ∞ ∝ ∈ ∉ ∩ ∪ ⊂"],
  ["Relations", "≈ ≠ ≤ ≥ ≡ → ← ↔ ⇒ ⇔"],
  ["Units and marks", "° ‰ µ Å ′ ″ ℃ x̄ ŷ"],
];

const Sep = () => <span className="mx-1 h-5 w-px shrink-0 bg-neutral-300" aria-hidden />;

/** One-row formatting toolbar for the chapter that has the cursor. */
export function Ribbon(props: {
  editor: Editor | null;
  collapsed: boolean;
  onToggle: () => void;
  pageSetup: PageSetup;
  onPageSetup: (next: PageSetup) => void;
  onCite: () => void;
}) {
  const { editor, pageSetup, onPageSetup, onCite } = props;
  const [pageOpen, setPageOpen] = useState(false);
  const [symbolsOpen, setSymbolsOpen] = useState(false);

  if (props.collapsed) {
    return (
      <div className="flex h-6 shrink-0 items-center justify-end border-b border-neutral-300 bg-[#fafafa] px-2">
        <button type="button" onClick={props.onToggle} className="flex items-center gap-1 rounded px-1.5 text-[11px] text-neutral-600 hover:bg-neutral-200">
          Show toolbar <ChevronDown size={13} aria-hidden />
        </button>
      </div>
    );
  }
  if (!editor) return <div className="h-10 shrink-0 border-b border-neutral-300 bg-[#fafafa]" />;

  const style = editor.isActive("heading", { level: 1 })
    ? "h1"
    : editor.isActive("heading", { level: 2 })
      ? "h2"
      : editor.isActive("heading", { level: 3 })
        ? "h3"
        : "p";
  const attrs = editor.getAttributes("textStyle") as { fontFamily?: string; fontSize?: string; lineHeight?: string; color?: string };
  const chain = () => editor.chain().focus();
  const inTable = editor.isActive("table");
  const align =
    (editor.getAttributes(style === "p" ? "paragraph" : "heading").textAlign as string | undefined) ??
    (style === "h1" ? "center" : style === "p" ? "justify" : "left");

  return (
    <div className="relative flex shrink-0 flex-wrap items-center gap-y-1 border-b border-neutral-300 bg-[#fafafa] px-2 py-1.5" role="toolbar" aria-label="Formatting">
      <Tool icon={Undo2} title="Undo (Ctrl+Z)" disabled={!editor.can().undo()} onClick={() => chain().undo().run()} />
      <Tool icon={Redo2} title="Redo (Ctrl+Y)" disabled={!editor.can().redo()} onClick={() => chain().redo().run()} />
      <Sep />
      <select
        className={`${selectClass} w-28`}
        aria-label="Paragraph style"
        title="Paragraph style"
        value={style}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "p") chain().setParagraph().run();
          else chain().setHeading({ level: Number(v[1]) as 1 | 2 | 3 }).run();
        }}
      >
        <option value="p">Normal text</option>
        <option value="h1">Heading 1</option>
        <option value="h2">Heading 2</option>
        <option value="h3">Heading 3</option>
      </select>
      <Sep />
      <select
        className={`${selectClass} w-36`}
        aria-label="Font"
        title="Font"
        value={attrs.fontFamily?.replace(/["']/g, "") ?? "Times New Roman"}
        onChange={(e) => chain().setFontFamily(e.target.value).run()}
      >
        {FONTS.map((f) => (
          <option key={f} value={f} style={{ fontFamily: f }}>
            {f}
          </option>
        ))}
      </select>
      <select
        className={`${selectClass} w-14`}
        aria-label="Font size"
        title="Font size"
        value={attrs.fontSize?.replace("pt", "") ?? "12"}
        onChange={(e) => chain().setFontSize(`${e.target.value}pt`).run()}
      >
        {SIZES.map((s) => (
          <option key={s}>{s}</option>
        ))}
      </select>
      <Sep />
      <Tool icon={Bold} title="Bold (Ctrl+B)" active={editor.isActive("bold")} onClick={() => chain().toggleBold().run()} />
      <Tool icon={Italic} title="Italic (Ctrl+I)" active={editor.isActive("italic")} onClick={() => chain().toggleItalic().run()} />
      <Tool icon={Underline} title="Underline (Ctrl+U)" active={editor.isActive("underline")} onClick={() => chain().toggleUnderline().run()} />
      <Tool icon={Strikethrough} title="Strikethrough" active={editor.isActive("strike")} onClick={() => chain().toggleStrike().run()} />
      <Tool icon={Superscript} title="Superscript, e.g. x² (Ctrl+.)" active={editor.isActive("superscript")} onClick={() => chain().toggleSuperscript().run()} />
      <Tool icon={Subscript} title="Subscript, e.g. H₂O (Ctrl+,)" active={editor.isActive("subscript")} onClick={() => chain().toggleSubscript().run()} />
      <label
        className="relative flex h-7 w-7 shrink-0 cursor-pointer flex-col items-center justify-center rounded hover:bg-neutral-200"
        title="Text colour"
      >
        <Baseline size={16} aria-hidden />
        <span className="absolute bottom-1 h-0.5 w-4 rounded" style={{ background: attrs.color ?? "#000" }} />
        <input type="color" aria-label="Text colour" className="sr-only" onChange={(e) => chain().setColor(e.target.value).run()} />
      </label>
      <Tool icon={Highlighter} title="Highlight" active={editor.isActive("highlight")} onClick={() => chain().toggleHighlight({ color: "#fff59d" }).run()} />
      <Sep />
      <Tool icon={AlignLeft} title="Align left" active={align === "left"} onClick={() => chain().setTextAlign("left").run()} />
      <Tool icon={AlignCenter} title="Centre" active={align === "center"} onClick={() => chain().setTextAlign("center").run()} />
      <Tool icon={AlignRight} title="Align right" active={align === "right"} onClick={() => chain().setTextAlign("right").run()} />
      <Tool icon={AlignJustify} title="Justify" active={align === "justify"} onClick={() => chain().setTextAlign("justify").run()} />
      <select
        className={`${selectClass} w-14`}
        aria-label="Line spacing"
        title="Line spacing"
        value={attrs.lineHeight ?? "1.5"}
        onChange={(e) => chain().selectParentNode().setLineHeight(e.target.value).run()}
      >
        {SPACING.map((s) => (
          <option key={s}>{s}</option>
        ))}
      </select>
      <Sep />
      <Tool icon={List} title="Bulleted list" active={editor.isActive("bulletList")} onClick={() => chain().toggleBulletList().run()} />
      <Tool icon={ListOrdered} title="Numbered list" active={editor.isActive("orderedList")} onClick={() => chain().toggleOrderedList().run()} />
      <Tool icon={TextQuote} title="Block quotation" active={editor.isActive("blockquote")} onClick={() => chain().toggleBlockquote().run()} />
      <Sep />
      <Tool icon={Table} title="Insert table (3 × 3)" onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} />
      {inTable && (
        <>
          <Tool icon={Rows3} title="Add a row below" onClick={() => chain().addRowAfter().run()} />
          <Tool icon={Columns3} title="Add a column to the right" onClick={() => chain().addColumnAfter().run()} />
          <Tool icon={Trash2} title="Delete this table" onClick={() => chain().deleteTable().run()} />
        </>
      )}
      <Tool
        icon={ImagePlus}
        title="Insert image from URL"
        onClick={() => {
          const src = window.prompt("Image URL");
          if (src) chain().setImage({ src }).run();
        }}
      />
      <Tool
        icon={Sigma}
        title="Insert a formula (LaTeX). Click a formula in the text to edit it."
        onClick={() => {
          const latex = askLatex();
          if (latex) chain().insertInlineMath({ latex }).run();
        }}
      />
      <Tool icon={Omega} title="Insert a symbol" active={symbolsOpen} onClick={() => setSymbolsOpen((v) => !v)} />
      <Tool icon={SeparatorHorizontal} title="Insert page break" onClick={() => chain().setHorizontalRule().run()} />
      <Sep />
      <Tool icon={FileCog} title="Page setup: paper size, orientation, margins" active={pageOpen} onClick={() => setPageOpen((v) => !v)} />

      <div className="ml-auto flex items-center gap-1 pl-2">
        <button
          type="button"
          title="Find the sources that support the sentence at the cursor (or the selected text) and insert the citation"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onCite}
          className="flex h-7 shrink-0 items-center gap-1.5 rounded bg-[#171717] px-2.5 text-[13px] font-medium text-white hover:bg-black"
        >
          <Quote size={13} aria-hidden /> Cite this sentence
        </button>
        <Tool icon={ChevronUp} title="Hide toolbar" onClick={props.onToggle} />
      </div>

      {symbolsOpen && (
        <div className="absolute left-1/2 top-full z-20 mt-1 w-80 -translate-x-1/2 rounded border border-neutral-300 bg-white p-3 shadow-lg" role="dialog" aria-label="Symbols">
          {SYMBOLS.map(([group, chars]) => (
            <div key={group} className="mb-2">
              <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-neutral-500">{group}</p>
              <div className="flex flex-wrap gap-0.5">
                {chars.split(" ").map((c) => (
                  <button
                    key={c}
                    type="button"
                    title={`Insert ${c}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => chain().insertContent(c).run()}
                    className="h-7 w-7 rounded font-serif text-[15px] hover:bg-neutral-200"
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <button type="button" onClick={() => setSymbolsOpen(false)} className="mt-1 w-full rounded border border-neutral-300 py-1 text-xs hover:bg-neutral-100">
            Close
          </button>
        </div>
      )}

      {pageOpen && (
        <div className="absolute right-2 top-full z-20 mt-1 w-64 rounded border border-neutral-300 bg-white p-3 text-[13px] shadow-lg" role="dialog" aria-label="Page setup">
          <p className="mb-2 font-semibold text-neutral-900">Page setup</p>
          <label className="mb-2 flex items-center justify-between gap-2">
            Paper size
            <select
              className="h-7 w-32 rounded border border-neutral-300 px-1"
              value={pageSetup.size}
              onChange={(e) => onPageSetup({ ...pageSetup, size: e.target.value as PageSetup["size"] })}
            >
              <option>A4</option>
              <option>Letter</option>
              <option>Legal</option>
            </select>
          </label>
          <label className="mb-2 flex items-center justify-between gap-2">
            Orientation
            <select
              className="h-7 w-32 rounded border border-neutral-300 px-1"
              value={pageSetup.orientation}
              onChange={(e) => onPageSetup({ ...pageSetup, orientation: e.target.value as PageSetup["orientation"] })}
            >
              <option value="portrait">Portrait</option>
              <option value="landscape">Landscape</option>
            </select>
          </label>
          <label className="flex items-center justify-between gap-2">
            Margins (cm)
            <input
              type="number"
              min={0.5}
              max={6}
              step={0.1}
              className="h-7 w-32 rounded border border-neutral-300 px-1"
              value={pageSetup.margin}
              onChange={(e) => onPageSetup({ ...pageSetup, margin: Number(e.target.value) || 2.54 })}
            />
          </label>
          <button type="button" onClick={() => setPageOpen(false)} className="mt-3 w-full rounded border border-neutral-300 py-1 text-xs hover:bg-neutral-100">
            Close
          </button>
        </div>
      )}
    </div>
  );
}
