import { randomUUID } from "node:crypto";
import { userAccess } from "@/lib/auth";
import { createProject, getProject, listProjects, updateProject, upsertDocument } from "@/lib/db";
import { docToText } from "@/lib/doc/tiptap";
import { chapterDoc, getTemplate } from "@/lib/templates";

/** The signed-in account and its projects. */
export async function GET() {
  const access = await userAccess();
  if (access instanceof Response) return access;
  const { db, user } = access;
  return Response.json({ user: { email: user.email }, projects: await listProjects(db, user.id) });
}

/** Create a project with the chapters and headings of the chosen template. */
export async function POST(request: Request) {
  const access = await userAccess();
  if (access instanceof Response) return access;
  const { db, user } = access;
  const body = (await request.json()) as { title?: string; template?: string };
  const title = body.title?.trim();
  if (!title) return Response.json({ error: "Title is required." }, { status: 400 });
  const id = randomUUID().slice(0, 8);
  const template = getTemplate(body.template ?? "blank");
  await createProject(db, id, title, template.id, user.id);
  await updateProject(db, id, {
    ...(template.citationStyle ? { citation_style: template.citationStyle } : {}),
    ...(template.pageSetup ? { page_setup: JSON.stringify(template.pageSetup) } : {}),
  });
  const project = await getProject(db, id);
  for (const chapter of template.chapters) {
    const contentJson = chapterDoc(chapter, template);
    await upsertDocument(db, id, { title: chapter.title, contentJson, contentText: docToText(contentJson), numbering: chapter.numbering ?? "arabic" });
  }
  return Response.json({ project });
}
