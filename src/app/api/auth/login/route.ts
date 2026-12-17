import { authenticate, loginLimits, normalizeEmail, noteAttempt, startSession, tooManyAttempts } from "@/lib/auth";
import { getDb } from "@/lib/db";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { email?: unknown; password?: unknown };
  const email = normalizeEmail(body.email);
  if (!email || typeof body.password !== "string" || !body.password) {
    return Response.json({ error: "Enter your email and password." }, { status: 400 });
  }
  const db = await getDb();
  const limits = loginLimits(request, email);
  const blocked = await tooManyAttempts(db, limits);
  if (blocked) return blocked;
  const user = await authenticate(db, email, body.password);
  if (!user) {
    // Only failures count, so signing in normally never locks anyone out.
    await noteAttempt(db, limits);
    return Response.json({ error: "Wrong email or password." }, { status: 400 });
  }
  await startSession(db, user.id);
  return Response.json({ user: { email: user.email } });
}
