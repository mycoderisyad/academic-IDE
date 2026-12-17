import { credentialsProblem, normalizeEmail, noteAttempt, register, registerLimits, startSession, tooManyAttempts } from "@/lib/auth";
import { getDb } from "@/lib/db";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { email?: unknown; password?: unknown };
  const email = normalizeEmail(body.email);
  const problem = credentialsProblem(email, body.password);
  if (problem) return Response.json({ error: problem }, { status: 400 });
  const db = await getDb();
  const limits = registerLimits(request);
  const blocked = await tooManyAttempts(db, limits);
  if (blocked) return blocked;
  await noteAttempt(db, limits);
  const user = await register(db, email, body.password as string);
  if (!user) return Response.json({ error: "This email already has an account. Sign in instead." }, { status: 409 });
  await startSession(db, user.id);
  return Response.json({ user: { email: user.email } });
}
