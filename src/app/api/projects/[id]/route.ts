import { getDb, updateProject } from "@/lib/db";
import { getProjectState } from "@/lib/project";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  const { id } = await params;
  const state = getProjectState(id);
  if (!state) return Response.json({ error: "Project not found." }, { status: 404 });
  return Response.json(state);
}

export async function PATCH(request: Request, { params }: Ctx) {
  const { id } = await params;
  const body = (await request.json()) as Record<string, string>;
  updateProject(getDb(), id, body);
  return Response.json(getProjectState(id));
}
