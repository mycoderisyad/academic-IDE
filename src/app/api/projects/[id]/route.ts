import { projectAccess } from "@/lib/auth";
import { deleteProject, updateProject } from "@/lib/db";
import { getProjectState } from "@/lib/project";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  const { id } = await params;
  const access = await projectAccess(id);
  if (access instanceof Response) return access;
  const state = await getProjectState(id);
  if (!state) return Response.json({ error: "Project not found." }, { status: 404 });
  return Response.json(state);
}

export async function PATCH(request: Request, { params }: Ctx) {
  const { id } = await params;
  const access = await projectAccess(id);
  if (access instanceof Response) return access;
  const body = (await request.json()) as Record<string, string>;
  await updateProject(access.db, id, body);
  return Response.json(await getProjectState(id));
}

/** Delete the project with its sources, history, chapters and findings. */
export async function DELETE(_request: Request, { params }: Ctx) {
  const { id } = await params;
  const access = await projectAccess(id);
  if (access instanceof Response) return access;
  await deleteProject(access.db, id);
  return Response.json({ ok: true });
}
