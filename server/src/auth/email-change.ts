import { SET_PASSWORD_LINK_MINUTES } from "@shared/limits";
import { withSystem } from "../db/tx";
import { verifyPassword } from "./password";
import { isSecretShaped, newSecret, sha256Hex } from "./session";

/**
 * Changing the sign-in address (Account settings). A signed-in member names
 * the new address and gives their current password, so a session left open
 * on someone else's screen cannot move the account to another inbox. An
 * account that signs in only with Google has no password and skips that
 * check. A single-use link goes to the new address, and the address changes
 * only when it is opened: until then the member keeps signing in with the
 * old one.
 *
 * An address another account already uses gets the same answer as a free
 * one, so the request cannot be used to learn who has an account; the owner
 * of that address is told instead (`email-change-taken`).
 *
 * Confirming changes the address, spends any set-password link still out for
 * the old address (which would otherwise create a new account under it),
 * ends every other session, and tells the old address what happened.
 *
 * Everything runs inside `withSystem`: users, sessions and auth_tokens are
 * not readable by app_user, the auth module's documented exception.
 */

export const EMAIL_CHANGE_PURPOSE = "email-change";

/** The confirm page with the token in the fragment, which browsers never send to a server. */
export function confirmEmailLink(appOrigin: string, token: string): string {
  const url = new URL("/network/confirm-email", appOrigin);
  url.hash = new URLSearchParams({ token }).toString();
  return url.toString();
}

export interface EmailChangeRequest {
  userId: string;
  email: string;
  password: string;
  ip: string | null;
  appOrigin: string;
}

export type EmailChangeRequestResult =
  /** `link` is the confirm link when one was sent (test mode keeps it); null when the address was taken. */
  | { ok: true; link: string | null }
  | { ok: false; reason: "no_account" | "same_address" | "password_needed" | "wrong_password" | "rate_limited" };

export async function requestEmailChange(input: EmailChangeRequest): Promise<EmailChangeRequestResult> {
  const started = await withSystem(async (db) => {
    // One request per account at a time, so the limits below cannot be raced.
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('email-change:' || $1, 0))", [input.userId]);
    const account = await db.maybeOne<{ email: string | null; hash: string | null }>(
      "SELECT email::text AS email, password_hash AS hash FROM users WHERE id = $1 AND deleted_at IS NULL",
      [input.userId],
    );
    if (!account?.email) return { done: { ok: false, reason: "no_account" } as const };
    if (account.email.toLowerCase() === input.email.trim().toLowerCase()) {
      return { done: { ok: false, reason: "same_address" } as const };
    }
    if (account.hash && input.password === "") return { done: { ok: false, reason: "password_needed" } as const };

    // The emailed-link limit (config.magic_links_per_hour), counted per
    // account, per new address and per network address.
    const counts = await db.one<{ limit: number; by_user: number; by_email: number; by_ip: number }>(
      `SELECT (SELECT (value #>> '{}')::int FROM config WHERE key = 'magic_links_per_hour') AS limit,
              count(*) FILTER (WHERE user_id = $1)::int AS by_user,
              count(*) FILTER (WHERE email = $2)::int AS by_email,
              count(*) FILTER (WHERE $3::inet IS NOT NULL AND ip_bucket(ip) = ip_bucket($3::inet))::int AS by_ip
         FROM auth_tokens
        WHERE purpose = '${EMAIL_CHANGE_PURPOSE}'
          AND created_at > now() - interval '1 hour'`,
      [input.userId, input.email, input.ip],
    );
    if (counts.by_user >= counts.limit || counts.by_email >= counts.limit || counts.by_ip >= counts.limit) {
      return { done: { ok: false, reason: "rate_limited" } as const };
    }
    if (!account.hash) return { email: account.email, hash: null, attemptId: null };

    // Password guesses here count against the same hourly failure limit as
    // signing in with the account's address, and are recorded before scrypt
    // runs, so parallel guesses are counted too.
    const failures = await db.one<{ limit: number; failed: number }>(
      `SELECT (SELECT (value #>> '{}')::int FROM config WHERE key = 'sign_in_failures_per_hour') AS limit,
              count(*)::int AS failed
         FROM sign_in_attempts
        WHERE email = $1 AND NOT succeeded AND created_at > now() - interval '1 hour'`,
      [account.email],
    );
    if (failures.failed >= failures.limit) return { done: { ok: false, reason: "rate_limited" } as const };
    const attempt = await db.one<{ id: string }>(
      "INSERT INTO sign_in_attempts (email, ip) VALUES ($1, $2::inet) RETURNING id::text AS id",
      [account.email, input.ip],
    );
    return { email: account.email, hash: account.hash, attemptId: attempt.id };
  });
  if (started.done) return started.done;

  // Outside any transaction: scrypt holds no connection.
  if (started.hash && !(await verifyPassword(input.password, started.hash))) {
    return { ok: false, reason: "wrong_password" };
  }

  return withSystem(async (db) => {
    // The password just checked must still be the account's, and the address
    // the same: a reset or another change that landed meanwhile wins.
    const live = await db.maybeOne<{ id: string }>(
      `SELECT id FROM users
        WHERE id = $1 AND deleted_at IS NULL AND email = $2 AND password_hash IS NOT DISTINCT FROM $3
        FOR UPDATE`,
      [input.userId, started.email, started.hash],
    );
    if (!live) return { ok: false, reason: "wrong_password" } as const;
    if (started.attemptId) {
      await db.query("UPDATE sign_in_attempts SET succeeded = true WHERE id = $1::bigint", [started.attemptId]);
    }

    const taken = await db.maybeOne<{ id: string }>("SELECT id FROM users WHERE email = $1", [input.email]);
    if (taken) {
      // Same answer to the member; only the address's owner hears about it.
      await db.query("SELECT enqueue_email($1, 'email-change-taken', '{}'::jsonb)", [input.email]);
      return { ok: true, link: null } as const;
    }

    // Only the latest request can be confirmed.
    await db.query(
      `UPDATE auth_tokens SET used_at = now() WHERE user_id = $1 AND purpose = '${EMAIL_CHANGE_PURPOSE}' AND used_at IS NULL`,
      [input.userId],
    );
    const token = newSecret();
    await db.query(
      `INSERT INTO auth_tokens (email, token_hash, purpose, expires_at, ip, user_id)
       VALUES ($1, $2, '${EMAIL_CHANGE_PURPOSE}', now() + make_interval(mins => $3), $4::inet, $5)`,
      [input.email, sha256Hex(token), SET_PASSWORD_LINK_MINUTES, input.ip, input.userId],
    );
    const link = confirmEmailLink(input.appOrigin, token);
    await db.query("SELECT enqueue_email($1, 'email-change-confirm', $2::jsonb)", [input.email, JSON.stringify({ link })]);
    return { ok: true, link } as const;
  });
}

export type EmailChangeConfirmResult =
  /** `signedIn`: the browser that confirmed is still signed in to the account. */
  | { ok: true; signedIn: boolean }
  | { ok: false; reason: "link_invalid" | "address_taken" };

const UNIQUE_VIOLATION = "23505";

/**
 * Uses an email-change token once. `sessionCookie` is the confirming
 * browser's own session, kept when it belongs to the account; every other
 * session the account had ends.
 */
export async function confirmEmailChange(token: string, sessionCookie?: string): Promise<EmailChangeConfirmResult> {
  if (!isSecretShaped(token)) return { ok: false, reason: "link_invalid" };
  const tokenHash = sha256Hex(token);
  const keep = isSecretShaped(sessionCookie) ? sha256Hex(sessionCookie) : null;
  try {
    return await withSystem(async (db) => {
      const row = await db.maybeOne<{ email: string; user_id: string }>(
        `UPDATE auth_tokens SET used_at = now()
          WHERE token_hash = $1 AND purpose = '${EMAIL_CHANGE_PURPOSE}' AND used_at IS NULL AND expires_at > now()
          RETURNING email::text AS email, user_id`,
        [tokenHash],
      );
      if (!row) return { ok: false, reason: "link_invalid" } as const;
      const account = await db.maybeOne<{ email: string }>(
        "SELECT email::text AS email FROM users WHERE id = $1 AND deleted_at IS NULL AND email IS NOT NULL FOR UPDATE",
        [row.user_id],
      );
      if (!account) return { ok: false, reason: "link_invalid" } as const;
      const taken = await db.maybeOne<{ id: string }>("SELECT id FROM users WHERE email = $1 AND id <> $2", [row.email, row.user_id]);
      if (taken) return { ok: false, reason: "address_taken" } as const;

      // The address this replaces stays on the token: the deletion sweep
      // clears what was sent to every address the account used (0029).
      await db.query("UPDATE auth_tokens SET replaced_email = $1 WHERE token_hash = $2", [account.email, tokenHash]);
      await db.query("UPDATE users SET email = $1, email_verified_at = now() WHERE id = $2", [row.email, row.user_id]);
      // A set-password link still out for the old address would create a new
      // account under it; spend them. Failed sign-ins for the old address no
      // longer concern this account.
      await db.query(
        "UPDATE auth_tokens SET used_at = now() WHERE email = $1 AND purpose = 'set-password' AND used_at IS NULL",
        [account.email],
      );
      const kept = await db.maybeOne<{ id: string }>(
        "SELECT id FROM sessions WHERE id = $1 AND user_id = $2 AND expires_at > now()",
        [keep, row.user_id],
      );
      await db.query("DELETE FROM sessions WHERE user_id = $1 AND id IS DISTINCT FROM $2", [row.user_id, kept?.id ?? null]);
      await db.query("SELECT enqueue_email($1, 'email-changed', '{}'::jsonb)", [account.email]);
      return { ok: true, signedIn: Boolean(kept) } as const;
    });
  } catch (error) {
    // Another account took the address between the check and the update.
    if ((error as { code?: string }).code === UNIQUE_VIOLATION) return { ok: false, reason: "address_taken" };
    throw error;
  }
}
