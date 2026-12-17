import { projectAccess } from "@/lib/auth";
import type { CitationStyle } from "@/lib/citations/format";
import { listDocuments, loadSources } from "@/lib/db";
import type { Node } from "@/lib/doc/tiptap";
import { exportDocx } from "@/lib/export/docx";
import { plainTitle, referencesTitle } from "@/lib/templates";

type Ctx = { params: Promise<{ id: string }> };

const STYLES = ["apa", "ieee", "chicago", "harvard"];

/** Download the whole project as a Word document. */
export async function GET(_request: Request, { params }: Ctx) {
  const { id } = await params;
  const access = await projectAccess(id);
  if (access instanceof Response) return access;
  const { db, project } = access;

  let pageSetup = { size: "A4" as const, orientation: "portrait" as const, margin: 2.54 };
  try {
    pageSetup = { ...pageSetup, ...JSON.parse(project.page_setup || "{}") };
  } catch {
    // keep defaults
  }
  const buffer = await exportDocx({
    title: project.title,
    documents: (await listDocuments(db, id)).map((d) => ({ title: d.title, contentJson: d.contentJson as Node, numbering: d.numbering })),
    sources: await loadSources(db, id, false),
    style: (STYLES.includes(project.citation_style) ? project.citation_style : "apa") as CitationStyle,
    pageSetup,
    referencesTitle: referencesTitle(project.template),
    plainTitle: plainTitle(project.template),
  });
  const name = project.title.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 80) || "document";
  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "Content-Disposition": `attachment; filename="${name}.docx"`,
      "Cache-Control": "no-store",
    },
  });
}
