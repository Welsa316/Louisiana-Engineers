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
 * Two limits, per address and per network address (`ip_bucket`: an IPv6
 * address counts as its /64), are counted from `sign_in_attempts` over the
 * last hour: `config.sign_in_failures_per_hour` for attempts that have not
 * succeeded, and `config.sign_in_attempts_per_hour` for every attempt, so
 * even correct passwords cannot be used to make the server hash without
 * end. A row is written before the password is checked and marked
 * `succeeded` only when it matches, so guesses sent in parallel are counted
 * while still in flight, and a request over either limit is refused before
 * any scrypt runs.
 */

export interface PasswordSignInRequest {
  email: string;
  password: string;
  /** The client address for the per-IP limits; null when unknown. */
  ip: string | null;
}

export type PasswordSignInResult =
  | { ok: true; signIn: SignIn }
  | { ok: false; reason: "bad_credentials" }
  | { ok: false; reason: "rate_limited" };

export interface PasswordSignInSeams {
  /**
   * Tests only: runs after the password was checked and before the session
   * is started, so a test can change the password in between.
   */
  afterCheck?: () => Promise<void>;
}

export async function signInWithPassword(
  input: PasswordSignInRequest,
  context: SignInContext = {},
  seams: PasswordSignInSeams = {},
): Promise<PasswordSignInResult> {
  const started = await withSystem(async (db) => {
    // The same lock order as the email links: network first, then address.
    if (input.ip) {
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('sign-in-ip:' || ip_bucket($1::inet)::text, 0))", [
        input.ip,
      ]);
    }
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('sign-in:' || lower($1), 0))", [input.email]);

    const limits = await db.one<{ failures: number; attempts: number }>(
      `SELECT (SELECT (value #>> '{}')::int FROM config WHERE key = 'sign_in_failures_per_hour') AS failures,
              (SELECT (value #>> '{}')::int FROM config WHERE key = 'sign_in_attempts_per_hour') AS attempts`,
    );
    const counts = await db.one<{ failed_email: number; failed_ip: number; all_email: number; all_ip: number }>(
      `SELECT count(*) FILTER (WHERE email = $1 AND NOT succeeded)::int AS failed_email,
              count(*) FILTER (WHERE $2::inet IS NOT NULL AND ip_bucket(ip) = ip_bucket($2::inet) AND NOT succeeded)::int AS failed_ip,
              count(*) FILTER (WHERE email = $1)::int AS all_email,
              count(*) FILTER (WHERE $2::inet IS NOT NULL AND ip_bucket(ip) = ip_bucket($2::inet))::int AS all_ip
         FROM sign_in_attempts
        WHERE created_at > now() - interval '1 hour'
          AND (email = $1 OR ($2::inet IS NOT NULL AND ip_bucket(ip) = ip_bucket($2::inet)))`,
      [input.email, input.ip],
    );
    if (
      counts.failed_email >= limits.failures ||
      counts.failed_ip >= limits.failures ||
      counts.all_email >= limits.attempts ||
      counts.all_ip >= limits.attempts
    ) {
      return null;
    }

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
  if (!matches || !started.userId || !started.hash) return { ok: false, reason: "bad_credentials" };
  await seams.afterCheck?.();

  const { userId, hash, attemptId } = started;
  const signIn = await withSystem(async (db) => {
    // The password checked above must still be the account's: a reset that
    // landed while scrypt ran ended every session, and this sign-in used the
    // old password, so it must not start a new one.
    const live = await db.maybeOne<{ id: string }>(
      `UPDATE users SET last_sign_in_at = now()
        WHERE id = $1 AND deleted_at IS NULL AND password_hash = $2
        RETURNING id`,
      [userId, hash],
    );
    if (!live) return null;
    await db.query("UPDATE sign_in_attempts SET succeeded = true WHERE id = $1::bigint", [attemptId]);
    return startSession(db, userId, context);
  });
  return signIn ? { ok: true, signIn } : { ok: false, reason: "bad_credentials" };
}
