import { notFound, redirect } from "next/navigation";
import { DocRender } from "@/components/DocRender";
import { PrintButton } from "@/components/PrintButton";
import { currentUser } from "@/lib/auth";
import { buildBibliography, inText, type CitationStyle } from "@/lib/citations/format";
import { getDb, getProject, listDocuments, loadSources } from "@/lib/db";
import { citedSids, type Node } from "@/lib/doc/tiptap";
import { plainTitle, referencesTitle } from "@/lib/templates";

export const dynamic = "force-dynamic";

const PAPER = { A4: "210mm 297mm", Letter: "8.5in 11in", Legal: "8.5in 14in" } as const;
const PAPER_MM = { A4: [210, 297], Letter: [215.9, 279.4], Legal: [215.9, 355.6] } as const;
const MM = 96 / 25.4;
const STYLES = ["apa", "ieee", "chicago", "harvard"];

/**
 * Print view: every chapter on a new page, then the reference list. "Save as
 * PDF" in the print dialog gives the PDF. Page numbers come from CSS page
 * margin boxes. Chapters that follow each other with the same numbering
 * setting form a run; every run has its own named page and its own counter,
 * so the count restarts where the setting changes, as in the editor. (The
 * built-in `page` counter cannot be reset from an element in Chromium.)
 */
export default async function PrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = await getDb();
  const user = await currentUser(db);
  if (!user) redirect("/login");
  const project = await getProject(db, id);
  if (!project || project.owner_id !== user.id) notFound();

  let setup: { size: keyof typeof PAPER; orientation: string; margin: number } = { size: "A4", orientation: "portrait", margin: 2.54 };
  try {
    setup = { ...setup, ...JSON.parse(project.page_setup || "{}") };
  } catch {
    // keep defaults
  }
  const style = (STYLES.includes(project.citation_style) ? project.citation_style : "apa") as CitationStyle;
  const documents = await listDocuments(db, id);
  const sources = await loadSources(db, id, false);
  const byId = new Map(sources.map((s) => [s.sid, s]));
  const { entries, numbers } = buildBibliography(
    style,
    sources,
    documents.flatMap((d) => citedSids(d.contentJson as Node)),
  );
  const label = (sid: string) => {
    const source = byId.get(sid);
    return source ? inText(style, [source], numbers) : "(?)";
  };
  const size = PAPER[setup.size] ?? PAPER.A4;

  // The editor lays pages out in whole pixels. Use the same text area here (paper size
  // stays exact, the margins absorb the sub-pixel rest), so lines and pages break at
  // the same words in the editor and in the PDF.
  const landscape = setup.orientation === "landscape";
  const [shortMm, longMm] = PAPER_MM[setup.size] ?? PAPER_MM.A4;
  const [paperW, paperH] = landscape ? [longMm * MM, shortMm * MM] : [shortMm * MM, longMm * MM];
  const marginPx = Math.round(setup.margin * 10 * MM);
  // 2px: the editor's page box has a 1px border on each side, inside its width.
  const marginX = (paperW - (Math.round(paperW) - 2 * marginPx - 2)) / 2;
  const marginY = (paperH - (Math.round(paperH) - 2 * marginPx)) / 2;

  // run[i] = index of the numbering run chapter i belongs to.
  const runs: string[] = [];
  const run = documents.map((d, i) => {
    if (i === 0 || documents[i - 1].numbering !== d.numbering) runs.push(d.numbering);
    return runs.length - 1;
  });
  const pageRules = runs
    .map((numbering, k) =>
      numbering === "none"
        ? ""
        : `@page run${k} { counter-increment: run${k}; @bottom-right { content: counter(run${k}${numbering === "roman" ? ", lower-roman" : ""}); font: 12pt "Times New Roman", serif; } }`,
    )
    .join("\n");

  return (
    <div className={`print-root ${plainTitle(project.template) ? "plain-title" : ""}`}>
      <style>{`
        @page { size: ${size}${setup.orientation === "landscape" ? " landscape" : ""}; margin: ${marginY.toFixed(3)}px ${marginX.toFixed(3)}px; }
        html { counter-reset: ${runs.map((_, k) => `run${k}`).join(" ") || "none"}; }
        ${pageRules}
      `}</style>
      <PrintButton title={project.title} />
      {documents.map((d, i) => (
        <section key={d.did} className="sheet print-sheet" style={{ page: `run${run[i]}` }}>
          <div className="sheet-content">
            <DocRender doc={d.contentJson as Node} label={label} />
          </div>
        </section>
      ))}
      {entries.length > 0 && (
        <section className="sheet print-sheet" style={{ page: `run${Math.max(0, runs.length - 1)}` }}>
          <div className="sheet-content">
            <h1>{referencesTitle(project.template)}</h1>
            {entries.map((e) => {
              const at = e.italic ? e.text.indexOf(e.italic) : -1;
              return (
                <p key={e.sid} className="reference-entry">
                  {at >= 0 && e.italic ? (
                    <>
                      {e.text.slice(0, at)}
                      <i>{e.italic}</i>
                      {e.text.slice(at + e.italic.length)}
                    </>
                  ) : (
                    e.text
                  )}
                </p>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
