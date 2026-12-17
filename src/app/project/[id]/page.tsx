import { notFound, redirect } from "next/navigation";
import { Workspace } from "@/components/Workspace";
import { currentUser } from "@/lib/auth";
import { getDb, getProject } from "@/lib/db";

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = await getDb();
  const user = await currentUser(db);
  if (!user) redirect("/login");
  const project = await getProject(db, id);
  if (!project || project.owner_id !== user.id) notFound();
  return <Workspace projectId={id} />;
}
