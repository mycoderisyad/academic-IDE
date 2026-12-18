import { projectAccess } from "@/lib/auth";
import { getSource } from "@/lib/db";
import { assertPublicUrl } from "@/lib/sources/ingest";

type Ctx = { params: Promise<{ id: string }> };

const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A small page for the viewer's frame when the original cannot be shown inside it. */
function note(message: string, link: string | null, status: number): Response {
  const open = link ? `<p><a href="${esc(link)}" target="_blank" rel="noreferrer">Open the original in a new tab</a></p>` : "";
  return new Response(
    `<!doctype html><meta charset="utf-8"><body style="font:14px/1.5 system-ui,sans-serif;color:#404040;padding:24px"><p>${esc(message)}</p>${open}</body>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}

/**
 * The source as it was published: the PDF behind the link the text was read from, passed
 * through so the viewer can show it in a frame (publishers refuse to be framed directly).
 * Nothing is stored: the file is fetched from the publisher each time it is opened.
 */
export async function GET(request: Request, { params }: Ctx) {
  const { id } = await params;
  const access = await projectAccess(id);
  if (access instanceof Response) return access;
  const source = await getSource(access.db, id, new URL(request.url).searchParams.get("sid") ?? "");
  if (!source) return note("This source is not in the project.", null, 404);
  const landing = source.doi ? `https://doi.org/${source.doi}` : source.url;
  if (!source.url) {
    return note(
      source.doi ? "No link to the file was recorded for this source." : "This source was added as a file or as text, so there is no original to fetch. The extracted text is all the project has.",
      landing,
      404,
    );
  }
  try {
    const res = await fetch(assertPublicUrl(source.url), {
      signal: AbortSignal.timeout(45_000),
      redirect: "follow",
      headers: { "User-Agent": "academic-ide/0.1", Accept: "application/pdf,*/*;q=0.5" },
    });
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !res.body) return note(`The publisher answered with HTTP ${res.status}.`, source.url, 502);
    if (!type.includes("pdf")) return note("The original of this source is a web page, not a PDF, and cannot be shown inside this view.", source.url, 415);
    return new Response(res.body, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${source.sid}.pdf"`,
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (error) {
    return note(`The original could not be fetched: ${error instanceof Error ? error.message : String(error)}`, source.url, 502);
  }
}
