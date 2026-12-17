import katex from "katex";
import type { CSSProperties, ReactNode } from "react";
import type { Node } from "@/lib/doc/tiptap";

/**
 * Read-only rendering of an editor document, used for the print view. Has no
 * hooks, so it also runs on the server. `label` turns a source id into the
 * in-text citation of the chosen style.
 */

const formula = (latex: unknown, displayMode: boolean) => ({
  __html: katex.renderToString(String(latex ?? ""), { throwOnError: false, displayMode }),
});

function inline(nodes: Node[] | undefined, label: (sid: string) => string): ReactNode[] {
  return (nodes ?? []).map((node, i) => {
    if (node.type === "citation") return <span key={i}>{label(String(node.attrs?.sid ?? ""))}</span>;
    if (node.type === "hardBreak") return <br key={i} />;
    if (node.type === "image") {
      // eslint-disable-next-line @next/next/no-img-element
      return <img key={i} src={String(node.attrs?.src ?? "")} alt={String(node.attrs?.alt ?? "")} width={Number(node.attrs?.width) || undefined} height={Number(node.attrs?.height) || undefined} />;
    }
    if (node.type === "inlineMath") return <span key={i} dangerouslySetInnerHTML={formula(node.attrs?.latex, false)} />;
    if (node.type !== "text") return null;
    const has = (type: string) => node.marks?.some((m) => m.type === type) ?? false;
    const ts = node.marks?.find((m) => m.type === "textStyle")?.attrs as
      | { fontFamily?: string; fontSize?: string; color?: string; lineHeight?: string }
      | undefined;
    const style: CSSProperties = {
      fontWeight: has("bold") ? 700 : undefined,
      fontStyle: has("italic") ? "italic" : undefined,
      textDecoration: [has("underline") && "underline", has("strike") && "line-through"].filter(Boolean).join(" ") || undefined,
      background: has("highlight") ? "#fff59d" : undefined,
      fontFamily: ts?.fontFamily,
      fontSize: ts?.fontSize,
      color: ts?.color,
      lineHeight: ts?.lineHeight,
    };
    const Tag = has("superscript") ? "sup" : has("subscript") ? "sub" : "span";
    return (
      <Tag key={i} style={style}>
        {node.text}
      </Tag>
    );
  });
}

function block(node: Node, key: number, label: (sid: string) => string): ReactNode {
  const align = node.attrs?.textAlign ? { textAlign: node.attrs.textAlign as CSSProperties["textAlign"] } : undefined;
  const children = () => (node.content ?? []).map((c, i) => block(c, i, label));
  switch (node.type) {
    case "heading": {
      const Tag = `h${Math.min(3, Math.max(1, Number(node.attrs?.level ?? 1)))}` as "h1" | "h2" | "h3";
      return (
        <Tag key={key} style={align}>
          {inline(node.content, label)}
        </Tag>
      );
    }
    case "paragraph":
      return (
        <p key={key} style={align}>
          {node.content?.length ? inline(node.content, label) : <br />}
        </p>
      );
    case "blockMath":
      return <div key={key} style={{ textAlign: "center", margin: "0.6em 0" }} dangerouslySetInnerHTML={formula(node.attrs?.latex, true)} />;
    case "bulletList":
      return <ul key={key}>{children()}</ul>;
    case "orderedList":
      return <ol key={key}>{children()}</ol>;
    case "listItem":
      return <li key={key}>{children()}</li>;
    case "blockquote":
      return <blockquote key={key}>{children()}</blockquote>;
    case "horizontalRule":
      return <hr key={key} />;
    case "image":
      return <p key={key}>{inline([node], label)}</p>;
    case "table":
      return (
        <table key={key}>
          <tbody>{children()}</tbody>
        </table>
      );
    case "tableRow":
      return <tr key={key}>{children()}</tr>;
    case "tableHeader":
      return <th key={key}>{children()}</th>;
    case "tableCell":
      return <td key={key}>{children()}</td>;
    default:
      return <div key={key}>{children()}</div>;
  }
}

export function DocRender(props: { doc: Node; label: (sid: string) => string }) {
  return <>{(props.doc.content ?? []).map((n, i) => block(n, i, props.label))}</>;
}
