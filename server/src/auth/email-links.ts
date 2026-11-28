import { SET_PASSWORD_LINK_MINUTES } from "@shared/limits";
import { passwordIsEmail } from "@shared/schemas/auth";
import { withSystem } from "../db/tx";
import { hashPassword } from "./password";
import { isSecretShaped, newSecret, sha256Hex } from "./session";
import { startSession, type SignIn, type SignInContext } from "./sign-in";

/**
 * The emailed link (section 5.1). It never signs anyone in by itself: it
 * opens the set-password page, which proves the address and chooses a
 * password in one step. Joining sends `verify-email`; a forgotten password
 * sends `password-reset`. Both answer the same way whether or not the
 * address has an account. Everything here runs inside `withSystem`: no
 * `app.user_id` exists yet, which is the auth module's documented exception.
 */

export const SET_PASSWORD_PURPOSE = "set-password";

export type LinkRequestKind = "register" | "forgot";

export interface LinkRequest {
  kind: LinkRequestKind;
  email: string;
  /** The client address for the per-IP limit; null when unknown. */
  ip: string | null;
  /** The app origin the link points at. */
  appOrigin: string;
}

/** `link` is null when nothing was sent (forgot, for an address with no account). */
export type LinkRequestResult = { ok: true; link: string | null } | { ok: false; reason: "rate_limited" };

/**
 * The set-password page with the token in the fragment, which browsers never
 * send to a server, so it stays out of edge and access logs. (Links sent
 * before this carried `?token=`; the page still reads those.)
 */
export function setPasswordLink(appOrigin: string, token: string): string {
  const url = new URL("/network/set-password", appOrigin);
  url.hash = new URLSearchParams({ token }).toString();
  return url.toString();
}

/**
 * Checks the hourly limits (per address and per network address, where an
 * IPv6 address counts as its /64; `config.magic_links_per_hour`),
 * then stores the token hash and queues the right email:
 *
 * - register, no account or no password yet: `verify-email`;
 * - register, the account already has a password: `password-reset`, so the
 *   owner can still get in, and nothing says the account exists;
 * - forgot, an account exists: `password-reset`;
 * - forgot, no account: nothing is sent, but a token row born used is
 *   stored anyway, so the limit (and so the answer) is the same as for an
 *   address that has one.
 *
 * The link is returned so test mode can keep it; callers must never send it to the client.
 */
export async function requestSetPasswordLink(input: LinkRequest): Promise<LinkRequestResult> {
  return withSystem(async (db) => {
    // Serialize requests for one IP, then for one address, so concurrent
    // sends cannot all read the same count and slip under either limit.
    // Always IP first, then address: one fixed order means no deadlock.
    if (input.ip) {
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('email-link-ip:' || ip_bucket($1::inet)::text, 0))", [
        input.ip,
      ]);
    }
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('email-link:' || lower($1), 0))", [input.email]);

    const { limit } = await db.one<{ limit: number }>(
      "SELECT (value #>> '{}')::int AS limit FROM config WHERE key = 'magic_links_per_hour'",
    );
    const counts = await db.one<{ by_email: number; by_ip: number }>(
      `SELECT count(*) FILTER (WHERE email = $1)::int AS by_email,
              count(*) FILTER (WHERE $2::inet IS NOT NULL AND ip_bucket(ip) = ip_bucket($2::inet))::int AS by_ip
         FROM auth_tokens
        WHERE purpose = $3
          AND created_at > now() - interval '1 hour'
          AND (email = $1 OR ($2::inet IS NOT NULL AND ip_bucket(ip) = ip_bucket($2::inet)))`,
      [input.email, input.ip, SET_PASSWORD_PURPOSE],
    );
    if (counts.by_email >= limit || counts.by_ip >= limit) return { ok: false, reason: "rate_limited" } as const;

    const account = await db.maybeOne<{ has_password: boolean }>(
      "SELECT password_hash IS NOT NULL AS has_password FROM users WHERE email = $1 AND deleted_at IS NULL",
      [input.email],
    );
    const template =
      input.kind === "register" ? (account?.has_password ? "password-reset" : "verify-email") : account ? "password-reset" : null;

    const token = newSecret();
    await db.query(
      `INSERT INTO auth_tokens (email, token_hash, purpose, expires_at, ip, used_at)
       VALUES ($1, $2, $3, now() + make_interval(mins => $4), $5::inet, CASE WHEN $6 THEN NULL ELSE now() END)`,
      [input.email, sha256Hex(token), SET_PASSWORD_PURPOSE, SET_PASSWORD_LINK_MINUTES, input.ip, template !== null],
    );
    if (!template) return { ok: true, link: null } as const;
    const link = setPasswordLink(input.appOrigin, token);
    await db.query("SELECT enqueue_email($1, $2, $3::jsonb)", [input.email, template, JSON.stringify({ link })]);
    return { ok: true, link } as const;
  });
}

export type SetPasswordResult =
  | { ok: true; signIn: SignIn }
  | { ok: false; reason: "link_invalid" }
  | { ok: false; reason: "password_is_email" };

const VALID_TOKEN = `token_hash = $1 AND purpose = '${SET_PASSWORD_PURPOSE}' AND used_at IS NULL AND expires_at > now()`;

/**
 * Uses a set-password token once: creates the account if the address has
 * none (verified, since the person opened the link), stores the new hash,
 * ends every other session the account had, and signs this browser in.
 *
 * The token is looked up first without being used, so a password that is
 * the address itself can be refused while the link still works, and so a
 * bogus token costs no scrypt. The UPDATE is the single-use guard: of two
 * concurrent submits, only one gets the row back.
 */
export async function setPasswordWithToken(token: string, password: string, context: SignInContext = {}): Promise<SetPasswordResult> {
  if (!isSecretShaped(token)) return { ok: false, reason: "link_invalid" };
  const tokenHash = sha256Hex(token);
  const pending = await withSystem((db) =>
    db.maybeOne<{ email: string }>(`SELECT email::text AS email FROM auth_tokens WHERE ${VALID_TOKEN}`, [tokenHash]),
  );
  if (!pending) return { ok: false, reason: "link_invalid" };
  if (passwordIsEmail(password, pending.email)) return { ok: false, reason: "password_is_email" };

  const hash = await hashPassword(password);
  return withSystem(async (db) => {
    const row = await db.maybeOne<{ email: string }>(
      `UPDATE auth_tokens SET used_at = now() WHERE ${VALID_TOKEN} RETURNING email::text AS email`,
      [tokenHash],
    );
    if (!row) return { ok: false, reason: "link_invalid" } as const;

    const user = await db.one<{ id: string }>(
      `INSERT INTO users (email, email_verified_at, last_sign_in_at, password_hash, password_set_at)
       VALUES ($1, now(), now(), $2, now())
       ON CONFLICT (email) DO UPDATE
          SET password_hash = EXCLUDED.password_hash,
              password_set_at = now(),
              last_sign_in_at = now(),
              email_verified_at = coalesce(users.email_verified_at, now())
       RETURNING id`,
      [row.email, hash],
    );
    // A new password ends every session the account had, and any other
    // link still out for the address. The failed sign-ins counted against
    // the address are cleared too (the owner has just proved who they are);
    // successful ones still count toward the overall ceiling.
    await db.query("DELETE FROM sessions WHERE user_id = $1", [user.id]);
    await db.query(
      `UPDATE auth_tokens SET used_at = now() WHERE email = $1 AND purpose = '${SET_PASSWORD_PURPOSE}' AND used_at IS NULL`,
      [row.email],
    );
    await db.query("DELETE FROM sign_in_attempts WHERE email = $1 AND NOT succeeded", [row.email]);
    return { ok: true, signIn: await startSession(db, user.id, context) } as const;
  });
}
