import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { cookies } from "next/headers";
import { AUTH_HEADER } from "./authHeader";
import {
  countAttempts,
  createUser,
  deleteSession,
  getDb,
  getProject,
  getSessionUser,
  getUserByEmail,
  recordAttempt,
  saveSession,
  type Db,
  type ProjectRow,
} from "./db";

/**
 * Accounts and sessions. A password is stored as a salted scrypt hash. A
 * session is a random token in an httpOnly cookie; the database keeps only its
 * SHA-256, so a copy of the database cannot be used to sign in.
 */

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

const SESSION_COOKIE = "aide_session";
const SESSION_DAYS = 30;
const KEY_BYTES = 64;

export interface User {
  id: string;
  email: string;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, KEY_BYTES);
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, salt, key] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !key) return false;
  const expected = Buffer.from(key, "hex");
  const actual = await scryptAsync(password, Buffer.from(salt, "hex"), expected.length);
  return timingSafeEqual(actual, expected);
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function normalizeEmail(email: unknown): string {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

/** A message for the form when the email or password cannot be accepted, otherwise null. */
export function credentialsProblem(email: string, password: unknown): string | null {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return "Enter a valid email address.";
  if (typeof password !== "string" || password.length < 8) return "The password needs at least 8 characters.";
  if (password.length > 200) return "The password is too long.";
  return null;
}

/** Create an account. Null when the email is already registered. */
export async function register(db: Db, email: string, password: string): Promise<User | null> {
  const row = await createUser(db, randomUUID(), email, await hashPassword(password));
  return row ? { id: row.id, email: row.email } : null;
}

/** The account for these credentials, or null. Takes as long for an unknown email as for a wrong password. */
export async function authenticate(db: Db, email: string, password: string): Promise<User | null> {
  const row = await getUserByEmail(db, email);
  if (!row) {
    await hashPassword(password);
    return null;
  }
  return (await verifyPassword(password, row.password_hash)) ? { id: row.id, email: row.email } : null;
}

/** Start a session for the account and set its cookie on the response being built. */
export async function startSession(db: Db, userId: string): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await saveSession(db, hashToken(token), userId, expires.toISOString());
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires,
  });
}

export async function endSession(db: Db): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) await deleteSession(db, hashToken(token));
  store.delete(SESSION_COOKIE);
}

/** The signed-in account of the current request, or null. */
export async function currentUser(db: Db): Promise<User | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return token ? getSessionUser(db, hashToken(token)) : null;
}

/** Attempts are kept this long; no limit below looks further back. */
const ATTEMPT_KEEP_MS = 60 * 60 * 1000;

export interface Limit {
  bucket: string;
  /** Attempts allowed inside the window. */
  max: number;
  windowMs: number;
}

/** The address the request came from, as the hosting proxy reports it. */
export function clientAddress(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "unknown";
}

/** Limits for signing in: failed attempts per address, and per account so one address cannot be swapped for many. */
export function loginLimits(request: Request, email: string): Limit[] {
  return [
    { bucket: `login:ip:${clientAddress(request)}`, max: 20, windowMs: 15 * 60 * 1000 },
    { bucket: `login:email:${email}`, max: 5, windowMs: 15 * 60 * 1000 },
  ];
}

/** Limit for creating accounts from one address. */
export function registerLimits(request: Request): Limit[] {
  return [{ bucket: `register:ip:${clientAddress(request)}`, max: 5, windowMs: ATTEMPT_KEEP_MS }];
}

/** The 429 response when any of the limits is used up, otherwise null. */
export async function tooManyAttempts(db: Db, limits: Limit[]): Promise<Response | null> {
  for (const limit of limits) {
    const since = new Date(Date.now() - limit.windowMs).toISOString();
    const [count] = await countAttempts(db, [limit.bucket], since);
    if (count >= limit.max) {
      const minutes = Math.ceil(limit.windowMs / 60_000);
      return Response.json(
        { error: `Too many attempts. Try again in ${minutes} minutes.` },
        { status: 429, headers: { "Retry-After": String(Math.ceil(limit.windowMs / 1000)) } },
      );
    }
  }
  return null;
}

/** Count one attempt against each of the limits. */
export function noteAttempt(db: Db, limits: Limit[]): Promise<void> {
  return recordAttempt(db, limits.map((l) => l.bucket), new Date(Date.now() - ATTEMPT_KEEP_MS).toISOString());
}

export function signInRequired(): Response {
  return Response.json({ error: "Sign in to continue." }, { status: 401, headers: { [AUTH_HEADER]: "1" } });
}

/** The database and the signed-in account, or the response to send when nobody is signed in. */
export async function userAccess(): Promise<{ db: Db; user: User } | Response> {
  const db = await getDb();
  const user = await currentUser(db);
  return user ? { db, user } : signInRequired();
}

/**
 * The project, for its owner only. Someone else's project answers exactly
 * like one that does not exist, so project ids cannot be probed.
 */
export async function projectAccess(projectId: string): Promise<{ db: Db; user: User; project: ProjectRow } | Response> {
  const access = await userAccess();
  if (access instanceof Response) return access;
  const project = await getProject(access.db, projectId);
  if (!project || project.owner_id !== access.user.id) {
    return Response.json({ error: "Project not found." }, { status: 404 });
  }
  return { ...access, project };
}
