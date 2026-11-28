import type { SignInRedirect } from "@shared/types/auth";
import { withSystem, type Db } from "../db/tx";
import { createSession, deleteSession, type NewSession } from "./session";
import { env } from "../env";
import { grantListedAdmin } from "./admin-grant";

/**
 * What every sign-in shares (section 5.1): finding or creating the account
 * for a verified address, starting a session and picking the landing page.
 * Password sign-in (`./password-login`), the set-password link
 * (`./email-links`), Google (`./google`) and test-mode `dev-login` all end
 * in `startSession`, which is also where ADMIN_EMAILS is applied. Everything
 * here runs inside `withSystem`: no `app.user_id` exists yet, which is the
 * auth module's documented exception.
 */

export interface SignIn {
  userId: string;
  session: NewSession;
  redirect: SignInRedirect;
}

export interface SignInContext {
  /** The cookie the browser already had; its session is replaced (rotation). */
  previousCookie?: string | null;
  userAgent?: string | null;
}

/**
 * Finds or creates the account for a verified address and starts a session.
 * Used by test-mode `dev-login`; Google sign-in and the set-password link
 * write the row themselves. A new address gets a `users` row with
 * `email_verified_at` set and a `profiles` row with `kind` null.
 */
export async function signInEmail(db: Db, email: string, context: SignInContext = {}): Promise<SignIn> {
  const user = await db.one<{ id: string }>(
    `INSERT INTO users (email, email_verified_at, last_sign_in_at)
     VALUES ($1, now(), now())
     ON CONFLICT (email) DO UPDATE
        SET last_sign_in_at = now(),
            email_verified_at = coalesce(users.email_verified_at, now())
     RETURNING id`,
    [email],
  );
  return startSession(db, user.id, context);
}

/** Replaces the browser's previous session (if any) with a new one and picks the landing page. */
export async function startSession(db: Db, userId: string, context: SignInContext = {}): Promise<SignIn> {
  await db.query("INSERT INTO profiles (id) VALUES ($1) ON CONFLICT (id) DO NOTHING", [userId]);
  await grantListedAdmin(db, userId, env.ADMIN_EMAILS);
  await deleteSession(db, context.previousCookie);
  const session = await createSession(db, userId, context.userAgent ?? null);
  return { userId, session, redirect: await landingPath(db, userId) };
}

/**
 * Where a signed-in person goes: the grace screen while a deletion is open
 * (before anything else, so a leaving member is never sent into onboarding),
 * onboarding while `kind` is null, otherwise their home. An administrator
 * who has not filled in a profile lands on the admin area instead.
 */
export async function landingPath(db: Db, userId: string): Promise<SignInRedirect> {
  const row = await db.one<{ kind: string | null; deleting: boolean; admin: boolean }>(
    `SELECT p.kind,
            EXISTS (SELECT 1 FROM admin_roles a WHERE a.profile_id = p.id AND a.revoked_at IS NULL) AS admin,
            EXISTS (
              SELECT 1 FROM account_deletions d
               WHERE d.profile_id = p.id AND d.canceled_at IS NULL AND d.executed_at IS NULL
            ) AS deleting
       FROM profiles p
      WHERE p.id = $1`,
    [userId],
  );
  if (row.deleting) return "/network/scheduled-for-deletion";
  if (row.kind === null) return row.admin ? "/network/admin" : "/network/onboarding";
  return "/network/me";
}

/** Test mode only: signs an address in directly, as if it had set a password. */
export function devSignIn(email: string, context: SignInContext = {}): Promise<SignIn> {
  return withSystem((db) => signInEmail(db, email, context));
}

/** Ends the session a cookie belongs to. */
export function endSession(cookie: string | null | undefined): Promise<void> {
  return withSystem((db) => deleteSession(db, cookie));
}

/**
 * Test mode keeps the last raw set-password link per address in memory,
 * because the database stores only hashes. Read through
 * `GET /api/auth/dev-last-link`.
 */
export const devLinks = new Map<string, string>();
