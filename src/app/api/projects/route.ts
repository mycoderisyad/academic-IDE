import { randomUUID } from "node:crypto";
import { createProject, getDb, listProjects, upsertDocument } from "@/lib/db";
import { docToText } from "@/lib/doc/tiptap";
import { chapterDoc, getTemplate } from "@/lib/templates";

export async function GET() {
  return Response.json({ projects: listProjects(getDb()) });
}

/** Create a project with the chapters and headings of the chosen template. */
export async function POST(request: Request) {
  const body = (await request.json()) as { title?: string; template?: string };
  const title = body.title?.trim();
  if (!title) return Response.json({ error: "Title is required." }, { status: 400 });
  const db = getDb();
  const id = randomUUID().slice(0, 8);
  const template = getTemplate(body.template ?? "blank");
  const project = createProject(db, id, title, template.id);
  for (const chapter of template.chapters) {
    const contentJson = chapterDoc(chapter);
    upsertDocument(db, id, { title: chapter.title, contentJson, contentText: docToText(contentJson), numbering: chapter.numbering ?? "arabic" });
  }
  return Response.json({ project });
}
