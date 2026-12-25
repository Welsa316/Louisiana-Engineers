import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import {
  confirmEmailChangeSchema,
  devLoginSchema,
  EMAIL_CHANGE_PASSWORD_NEEDED,
  EMAIL_CHANGE_PASSWORD_WRONG,
  EMAIL_CHANGE_SAME,
  emailChangeSchema,
  emailOnlySchema,
  loginSchema,
  PASSWORD_IS_EMAIL,
  setPasswordSchema,
} from "@shared/schemas/auth";
import {
  GOOGLE_SIGN_IN_FAILED_PATH,
  SIGN_IN_FAILED_PATH,
  type DevLastLinkResponse,
  type DevLoginResponse,
  type MeResponse,
  type SessionUser,
  type AccountSignIn,
  type EmailChangeConfirmed,
  type SignedInResponse,
} from "@shared/types/auth";
import type { ApprovalState, MentorStatus, ProfileKind } from "@shared/types/common";
import {
  beginGoogleSignIn,
  completeGoogleSignIn,
  GOOGLE_STATE_COOKIE,
  GOOGLE_STATE_MINUTES,
  googleClient,
  type GoogleConfig,
} from "../auth/google";
import { confirmEmailChange, requestEmailChange } from "../auth/email-change";
import { requestSetPasswordLink, setPasswordWithToken, type LinkRequestKind } from "../auth/email-links";
import { allowedOrigins, originCheck, requireUser, sessionUserId, userIdOf } from "../auth/middleware";
import { signInWithPassword } from "../auth/password-login";
import { clearSessionCookie, cookieIsSecure, readSessionCookie, setSessionCookie } from "../auth/session";
import { devLinks, devSignIn, endSession, type SignIn } from "../auth/sign-in";
import { withSystem, withUser } from "../db/tx";
import { env, type Env } from "../env";
import { AppError } from "../http/errors";
import { validate } from "../http/validate";

/**
 * `/api/auth/*`: email and password sign-in, the emailed set-password link
 * (joining and forgotten passwords), Google sign-in, sign-out and the
 * current session (section 5.1). Mounted by the aggregator at `/auth`.
 */

export interface AuthRouteOptions {
  nodeEnv?: Env["NODE_ENV"];
  /** Read the client IP from `X-Forwarded-For` (only behind a trusted proxy). */
  trustProxy?: boolean;
  /** Trusted proxies that append to `X-Forwarded-For` (see `clientIp`). */
  trustProxyHops?: number;
  appOrigin?: string;
  /**
   * Google OAuth client values; defaults to `GOOGLE_CLIENT_ID` and
   * `GOOGLE_CLIENT_SECRET`. null, or either value missing, turns both Google
   * routes into 404s.
   */
  google?: GoogleConfig | null;
}

export function createAuthRoutes(options: AuthRouteOptions = {}): Hono {
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV;
  const trustProxy = options.trustProxy ?? env.TRUST_PROXY;
  const trustProxyHops = options.trustProxyHops ?? env.TRUST_PROXY_HOPS;
  const appOrigin = options.appOrigin ?? env.APP_ORIGIN;
  const secure = cookieIsSecure(nodeEnv, appOrigin);
  const origins = allowedOrigins(appOrigin, nodeEnv);
  const testMode = nodeEnv === "test";
  const googleConfig =
    options.google !== undefined ? options.google : { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET };
  const google = googleClient(googleConfig, appOrigin);
  const googleCookie = { httpOnly: true, secure, sameSite: "Lax", path: "/api/auth/google" } as const;

  const signedIn = (c: Context, signIn: SignIn) => {
    setSessionCookie(c, signIn.session.value, secure);
    c.header("Cache-Control", "no-store");
    return c.json<SignedInResponse>({ redirect: signIn.redirect });
  };
  const context = (c: Context) => ({ previousCookie: readSessionCookie(c), userAgent: c.req.header("user-agent") });

  const app = new Hono();

  // Join and forgot password both answer 202 {} for any well-formed address,
  // so neither can be used to learn whether an account exists.
  const sendLink = async (c: Context, kind: LinkRequestKind, email: string) => {
    const result = await requestSetPasswordLink({ kind, email, ip: clientIp(c, trustProxy, trustProxyHops), appOrigin });
    if (!result.ok) throw new AppError(429, "rate_limited", "email link rate limit");
    if (testMode && result.link) devLinks.set(email.toLowerCase(), result.link);
    return c.json({}, 202);
  };
  app.post("/register", originCheck(origins), validate(emailOnlySchema), (c) => sendLink(c, "register", c.req.valid("json").email));
  app.post("/forgot", originCheck(origins), validate(emailOnlySchema), (c) => sendLink(c, "forgot", c.req.valid("json").email));

  // Settings, Account: a signed-in person asks for a link to change their
  // password (or to set one, for a Google-only account). The link goes to the
  // account's own address, read here rather than taken from the request.
  app.post("/password-link", originCheck(origins), requireUser, async (c) => {
    const id = userIdOf(c);
    const row = await withSystem((db) =>
      db.maybeOne<{ email: string | null }>("SELECT email::text AS email FROM users WHERE id = $1 AND deleted_at IS NULL", [id]),
    );
    if (!row?.email) throw new AppError(409, "no_email", "account has no address to send a link to");
    return sendLink(c, "forgot", row.email);
  });

  // Settings, Account: the address this account signs in with, shown only to
  // its own session, and whether it has a password (a Google-only account
  // has none, so changing the address asks for none).
  app.get("/account", requireUser, async (c) => {
    c.header("Cache-Control", "no-store");
    const row = await withSystem((db) =>
      db.maybeOne<{ email: string | null; has_password: boolean }>(
        "SELECT email::text AS email, password_hash IS NOT NULL AS has_password FROM users WHERE id = $1 AND deleted_at IS NULL",
        [userIdOf(c)],
      ),
    );
    return c.json<AccountSignIn>({ email: row?.email ?? null, hasPassword: row?.has_password ?? false });
  });

  // Settings, Account: change the sign-in address. A link goes to the new
  // address; nothing changes until it is opened (auth/email-change.ts).
  app.post("/email-change", originCheck(origins), requireUser, validate(emailChangeSchema), async (c) => {
    const { email, password } = c.req.valid("json");
    const result = await requestEmailChange({
      userId: userIdOf(c),
      email,
      password,
      ip: clientIp(c, trustProxy, trustProxyHops),
      appOrigin,
    });
    if (!result.ok) {
      if (result.reason === "rate_limited") throw new AppError(429, "rate_limited", "email change rate limit");
      if (result.reason === "no_account") throw new AppError(409, "no_email", "account has no address to change");
      const [path, message] =
        result.reason === "same_address"
          ? ["email", EMAIL_CHANGE_SAME]
          : result.reason === "password_needed"
            ? ["password", EMAIL_CHANGE_PASSWORD_NEEDED]
            : ["password", EMAIL_CHANGE_PASSWORD_WRONG];
      throw new AppError(400, "validation", "email change refused", { issues: [{ code: "custom", path: [path], message }] });
    }
    if (testMode && result.link) devLinks.set(email.toLowerCase(), result.link);
    return c.json({}, 202);
  });

  app.post("/email-change/confirm", originCheck(origins), validate(confirmEmailChangeSchema), async (c) => {
    c.header("Cache-Control", "no-store");
    const result = await confirmEmailChange(c.req.valid("json").token, readSessionCookie(c));
    if (!result.ok && result.reason === "address_taken") throw new AppError(409, "address_taken", "address already in use");
    if (!result.ok) throw new AppError(400, "link_invalid", "email change link refused");
    return c.json<EmailChangeConfirmed>({ signedIn: result.signedIn });
  });

  // The set-password page posts the emailed token with the new password.
  app.post("/password", originCheck(origins), validate(setPasswordSchema), async (c) => {
    const { token, password } = c.req.valid("json");
    const result = await setPasswordWithToken(token, password, context(c));
    if (!result.ok && result.reason === "password_is_email") {
      throw new AppError(400, "validation", "password is the address", {
        issues: [{ code: "custom", path: ["password"], message: PASSWORD_IS_EMAIL }],
      });
    }
    if (!result.ok) throw new AppError(400, "link_invalid", "set-password link refused");
    return signedIn(c, result.signIn);
  });

  app.post("/login", originCheck(origins), validate(loginSchema), async (c) => {
    const { email, password } = c.req.valid("json");
    const result = await signInWithPassword({ email, password, ip: clientIp(c, trustProxy, trustProxyHops) }, context(c));
    if (!result.ok && result.reason === "rate_limited") throw new AppError(429, "rate_limited", "sign-in failure limit");
    if (!result.ok) throw new AppError(401, "bad_credentials", "sign-in refused");
    return signedIn(c, result.signIn);
  });

  // Magic-link sign-in was retired (0024). A link from an old email lands
  // on the sign-in screen with an explanation instead of an error page.
  app.get("/callback", (c) => {
    c.header("Cache-Control", "no-store");
    return c.redirect(SIGN_IN_FAILED_PATH, 302);
  });

  // Google sign-in. Both routes answer 404 unless the client id and secret are set.
  app.get("/google", (c) => {
    if (!google) throw new AppError(404, "not_found", "google sign-in is not configured");
    const start = beginGoogleSignIn(google);
    // Lax: Google's redirect back is a top-level GET from another site.
    setCookie(c, GOOGLE_STATE_COOKIE, start.cookie, { ...googleCookie, maxAge: GOOGLE_STATE_MINUTES * 60 });
    c.header("Cache-Control", "no-store");
    return c.redirect(start.url.toString(), 302);
  });

  app.get("/google/callback", async (c) => {
    if (!google || !googleConfig?.clientId) throw new AppError(404, "not_found", "google sign-in is not configured");
    const stateCookie = getCookie(c, GOOGLE_STATE_COOKIE);
    // The state is single use: cleared whatever the outcome.
    deleteCookie(c, GOOGLE_STATE_COOKIE, googleCookie);
    c.header("Cache-Control", "no-store");
    // Google reports a cancel or a refusal as `?error=`; nothing is exchanged then.
    let signIn: Awaited<ReturnType<typeof completeGoogleSignIn>> = null;
    if (!c.req.query("error")) {
      try {
        signIn = await completeGoogleSignIn(
          google,
          googleConfig.clientId,
          { code: c.req.query("code"), state: c.req.query("state"), cookie: stateCookie },
          context(c),
        );
      } catch (error) {
        // A top-level navigation: send the person back to sign in rather than
        // show a JSON 500. Log the error code only, never the address.
        console.error("[auth] google sign-in failed", (error as { code?: string }).code ?? "unknown");
      }
    }
    if (!signIn) return c.redirect(GOOGLE_SIGN_IN_FAILED_PATH, 302);
    setSessionCookie(c, signIn.session.value, secure);
    return c.redirect(signIn.redirect, 302);
  });

  app.post("/signout", originCheck(origins), async (c) => {
    await endSession(readSessionCookie(c));
    clearSessionCookie(c, secure);
    return c.json({});
  });

  app.get("/me", async (c) => {
    c.header("Cache-Control", "no-store");
    const id = await sessionUserId(c);
    const user = id ? await loadSessionUser(id) : null;
    return c.json<MeResponse>({ user });
  });

  if (testMode) {
    // Test-only shortcuts for end-to-end specs. Never registered outside NODE_ENV=test.
    app.post("/dev-login", validate(devLoginSchema), async (c) => {
      const { email } = c.req.valid("json");
      const signIn = await devSignIn(email, context(c));
      setSessionCookie(c, signIn.session.value, secure);
      return c.json<DevLoginResponse>({ userId: signIn.userId, redirect: signIn.redirect });
    });

    app.get("/dev-last-link", (c) => {
      const email = (c.req.query("email") ?? "").trim().toLowerCase();
      const link = devLinks.get(email);
      if (!link) throw new AppError(404, "not_found", "no link for that address");
      return c.json<DevLastLinkResponse>({ link });
    });
  }

  return app;
}

/** The auth area as the API mounts it, configured from the environment. */
export const authRoutes = createAuthRoutes();

/* ------------------------------------------------------------ helpers */

async function loadSessionUser(id: string): Promise<SessionUser | null> {
  // Runs as the user: the owner policies on profiles and account_deletions apply.
  const row = await withUser(id, (db) =>
    db.maybeOne<{
      first_name: string | null;
      kind: ProfileKind | null;
      approval_state: ApprovalState;
      is_admin: boolean;
      mentor_status: MentorStatus | null;
      deleting: boolean;
    }>(
      `SELECT nullif(btrim(p.first_name), '') AS first_name,
              p.kind,
              p.approval_state,
              (SELECT s.status::text FROM mentorship_settings s WHERE s.profile_id = p.id) AS mentor_status,
              is_admin() AS is_admin,
              EXISTS (
                SELECT 1 FROM account_deletions d
                 WHERE d.profile_id = p.id AND d.canceled_at IS NULL AND d.executed_at IS NULL
              ) AS deleting
         FROM profiles p
        WHERE p.id = app_uid()`,
    ),
  );
  if (!row) return null;
  return {
    id,
    firstName: row.first_name,
    kind: row.kind,
    approvalState: row.approval_state,
    isAdmin: row.is_admin,
    mentorStatus: row.mentor_status,
    hasDeletionScheduled: row.deleting,
  };
}

/**
 * The client address for the per-IP limit. Behind a trusted proxy, a client
 * can prepend anything to `X-Forwarded-For`, but each trusted proxy appends
 * the peer it saw, so the address is the entry `hops` places from the right
 * (1 = the last entry, appended by the one proxy in front of us). Without a
 * trusted proxy it is the socket's peer address (absent when the app is
 * called in-process, as in tests).
 */
export function clientIp(c: Context, trustProxy: boolean, hops = env.TRUST_PROXY_HOPS): string | null {
  if (trustProxy) {
    const entries = (c.req.header("x-forwarded-for") ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    const candidate = entries[entries.length - Math.max(1, hops)];
    if (candidate && isIp(candidate)) return candidate;
  }
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming;
  const address = incoming?.socket?.remoteAddress;
  return address && isIp(address) ? address.replace(/^::ffff:/, "") : null;
}

function isIp(value: string): boolean {
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(value) || (/^[0-9a-fA-F:.]+$/.test(value) && value.includes(":"));
}
