import { endSession } from "@/lib/auth";
import { getDb } from "@/lib/db";

export async function POST() {
  await endSession(await getDb());
  return Response.json({ ok: true });
}
