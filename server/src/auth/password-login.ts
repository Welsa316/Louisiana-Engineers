import { withSystem } from "../db/tx";
import { verifyPassword } from "./password";
import { startSession, type SignIn, type SignInContext } from "./sign-in";

/**
 * Email and password sign-in (section 5.1). Every failure (no such address,
 * an account with no password yet, a wrong password) answers the same, and
 * costs the same scrypt. Account reads and writes run inside `withSystem`:
 * no `app.user_id` exists yet, which is the auth module's documented
 * exception.
 *
 * The limit, `config.sign_in_failures_per_hour` per address and per IP, is
 * counted from `sign_in_attempts`. A row is written before the password is
 * checked and deleted only when it matches, so guesses sent in parallel are
 * counted while they are still in flight, and a request over the limit is
 * refused before any scrypt runs.
 */

export interface PasswordSignInRequest {
  email: string;
  password: string;
  /** The client address for the per-IP limit; null when unknown. */
  ip: string | null;
}

export type PasswordSignInResult =
  | { ok: true; signIn: SignIn }
  | { ok: false; reason: "bad_credentials" }
  | { ok: false; reason: "rate_limited" };

export async function signInWithPassword(input: PasswordSignInRequest, context: SignInContext = {}): Promise<PasswordSignInResult> {
  const started = await withSystem(async (db) => {
    // The same lock order as the email links: IP first, then address.
    if (input.ip) {
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('sign-in-ip:' || $1, 0))", [input.ip]);
    }
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('sign-in:' || lower($1), 0))", [input.email]);

    const { limit } = await db.one<{ limit: number }>(
      "SELECT (value #>> '{}')::int AS limit FROM config WHERE key = 'sign_in_failures_per_hour'",
    );
    const counts = await db.one<{ by_email: number; by_ip: number }>(
      `SELECT count(*) FILTER (WHERE email = $1)::int AS by_email,
              count(*) FILTER (WHERE $2::inet IS NOT NULL AND ip = $2::inet)::int AS by_ip
         FROM sign_in_attempts
        WHERE created_at > now() - interval '1 hour'
          AND (email = $1 OR ($2::inet IS NOT NULL AND ip = $2::inet))`,
      [input.email, input.ip],
    );
    if (counts.by_email >= limit || counts.by_ip >= limit) return null;

    // Housekeeping: attempts older than a day count for nothing.
    await db.query("DELETE FROM sign_in_attempts WHERE created_at < now() - interval '1 day'");
    const attempt = await db.one<{ id: string }>(
      "INSERT INTO sign_in_attempts (email, ip) VALUES ($1, $2::inet) RETURNING id::text AS id",
      [input.email, input.ip],
    );
    const account = await db.maybeOne<{ id: string; password_hash: string | null }>(
      "SELECT id, password_hash FROM users WHERE email = $1 AND deleted_at IS NULL",
      [input.email],
    );
    return { attemptId: attempt.id, userId: account?.id ?? null, hash: account?.password_hash ?? null };
  });
  if (!started) return { ok: false, reason: "rate_limited" };

  // Outside any transaction: scrypt holds no connection. A null hash still
  // runs scrypt against a dummy, so a missing account takes as long.
  const matches = await verifyPassword(input.password, started.hash);
  if (!matches || !started.userId) return { ok: false, reason: "bad_credentials" };

  const userId = started.userId;
  const signIn = await withSystem(async (db) => {
    await db.query("DELETE FROM sign_in_attempts WHERE id = $1::bigint", [started.attemptId]);
    const live = await db.maybeOne<{ id: string }>(
      "UPDATE users SET last_sign_in_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id",
      [userId],
    );
    return live ? startSession(db, userId, context) : null;
  });
  return signIn ? { ok: true, signIn } : { ok: false, reason: "bad_credentials" };
}
