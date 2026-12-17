import type { ReactNode } from "react";

export type OpenSource = (sid: string, highlight?: { start: number; end: number }) => void;

export const chipClass = "mx-0.5 rounded bg-[#ededed] px-1 font-mono text-[11px] text-[#171717] hover:bg-[#d4d4d4]";

const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\s][^*\n]*\*|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|\[\[cite:s\d+\]\]|\bs\d{3,4}\b)/g;

/** One line of text: bold, italic, code, links, and source ids (s0012) as buttons that open the source. */
function Inline(props: { text: string; onOpenSource: OpenSource }): ReactNode {
  return props.text.split(INLINE).map((part, i) => {
    if (!part) return null;
    if (/^\*\*[^*]+\*\*$/.test(part)) {
      return (
        <strong key={i} className="font-semibold">
          <Inline text={part.slice(2, -2)} onOpenSource={props.onOpenSource} />
        </strong>
      );
    }
    if (/^`[^`]+`$/.test(part)) {
      return (
        <code key={i} className="rounded bg-[#f0f0f0] px-1 font-mono text-[12px]">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (/^\*[^*]+\*$/.test(part)) return <em key={i}>{part.slice(1, -1)}</em>;
    const link = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
    if (link) {
      return (
        <a key={i} href={link[2]} target="_blank" rel="noreferrer" className="underline hover:text-black">
          {link[1]}
        </a>
      );
    }
    const sid = /^(\[\[cite:s\d+\]\]|s\d{3,4})$/.test(part) ? part.match(/s\d{3,4}/)?.[0] : null;
    if (sid) {
      return (
        <button key={i} type="button" onClick={() => props.onOpenSource(sid)} className={chipClass}>
          {sid}
        </button>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

/** Plain text with source ids as buttons; what the author typed is shown as typed. */
export function WithRefs(props: { text: string; onOpenSource: OpenSource }) {
  return <>{props.text.split(/(\[\[cite:s\d+\]\]|\bs\d{3,4}\b)/g).map((part, i) => (/^(\[\[cite:s\d+\]\]|s\d{3,4})$/.test(part) ? <Inline key={i} text={part} onOpenSource={props.onOpenSource} /> : <span key={i}>{part}</span>))}</>;
}

const LIST = /^(\s*)([-*•]|\d+[.)])\s+(.*)$/;
const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

/**
 * The subset of Markdown an agent answers in: headings, lists, tables, code
 * blocks and inline emphasis. Lines that start with "›" are the steps Savant
 * took (a search, a source added) and are set apart from its words.
 */
export function Markdown(props: { text: string; onOpenSource: OpenSource }) {
  const { onOpenSource } = props;
  const lines = props.text.replace(/\r\n?/g, "\n").split("\n");
  const out: ReactNode[] = [];
  const inline = (text: string) => <Inline text={text} onOpenSource={onOpenSource} />;

  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    const key = out.length;
    if (!line.trim()) {
      i += 1;
    } else if (line.startsWith("```")) {
      const code: string[] = [];
      for (i += 1; i < lines.length && !lines[i].startsWith("```"); i += 1) code.push(lines[i]);
      i += 1;
      out.push(
        <pre key={key} className="overflow-x-auto rounded bg-[#f5f5f5] p-2 font-mono text-[12px] leading-4">
          {code.join("\n")}
        </pre>,
      );
    } else if (/^#{1,6}\s/.test(line)) {
      out.push(
        <p key={key} className="pt-1 font-semibold text-neutral-900">
          {inline(line.replace(/^#+\s+/, ""))}
        </p>,
      );
      i += 1;
    } else if (line.startsWith("›")) {
      const steps: string[] = [];
      for (; i < lines.length && lines[i].startsWith("›"); i += 1) steps.push(lines[i].slice(1).trim());
      out.push(
        <ul key={key} className="space-y-0.5 border-l-2 border-neutral-300 pl-2 text-xs leading-4 text-neutral-600">
          {steps.map((s, k) => (
            <li key={k}>{inline(s)}</li>
          ))}
        </ul>,
      );
    } else if (line.trim().startsWith("|") && /^\s*\|?[\s:|-]*-{2,}[\s:|-]*$/.test(lines[i + 1] ?? "")) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].trim().startsWith("|"); i += 1) rows.push(cells(lines[i]));
      out.push(
        <div key={key} className="overflow-x-auto">
          <table className="w-full border-collapse text-xs leading-4">
            <thead>
              <tr>
                {head.map((c, k) => (
                  <th key={k} className="border-b border-neutral-300 px-1.5 py-1 text-left font-semibold">
                    {inline(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, k) => (
                <tr key={k}>
                  {r.map((c, j) => (
                    <td key={j} className="border-b border-neutral-200 px-1.5 py-1 align-top">
                      {inline(c)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
    } else if (LIST.test(line)) {
      const items: { indent: number; marker: string; text: string }[] = [];
      for (; i < lines.length; i += 1) {
        const m = lines[i].match(LIST);
        if (m) items.push({ indent: m[1].length, marker: /\d/.test(m[2]) ? m[2] : "•", text: m[3] });
        // A wrapped line belongs to the item above it.
        else if (lines[i].trim() && /^\s+/.test(lines[i]) && items.length) items[items.length - 1].text += ` ${lines[i].trim()}`;
        else break;
      }
      out.push(
        <div key={key} className="space-y-0.5">
          {items.map((item, k) => (
            <div key={k} className="flex gap-1.5" style={{ paddingLeft: Math.min(item.indent, 8) * 6 }}>
              <span className="shrink-0 tabular-nums text-neutral-500">{item.marker}</span>
              <span className="min-w-0">{inline(item.text)}</span>
            </div>
          ))}
        </div>,
      );
    } else {
      const para: string[] = [];
      for (; i < lines.length && lines[i].trim() && !/^(#{1,6}\s|›|```)/.test(lines[i]) && !LIST.test(lines[i]) && !lines[i].trim().startsWith("|"); i += 1) {
        para.push(lines[i]);
      }
      out.push(
        <p key={key} className="whitespace-pre-wrap">
          {inline(para.join("\n"))}
        </p>,
      );
    }
  }
  return <div className="space-y-2 text-neutral-900">{out}</div>;
}
