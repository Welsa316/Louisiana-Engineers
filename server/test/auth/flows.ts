import type { Hono } from "hono";
import type { Pool } from "pg";
import { expect } from "vitest";

/**
 * The sign-in steps as a browser takes them, for the auth tests and for any
 * other test that needs a real session the way a member gets one: ask for a
 * link (join or forgot), read it from the test-only dev-last-link route,
 * post the new password with its token, or sign in with a password.
 */

export const ORIGIN = "http://127.0.0.1:8787";
export const DEFAULT_IP = "203.0.113.7";

export interface PostOptions {
  ip?: string;
  cookie?: string;
  origin?: string | null;
  userAgent?: string;
}

export function post(app: Hono, path: string, body: unknown, options: PostOptions = {}): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-forwarded-for": options.ip ?? DEFAULT_IP,
  };
  if (options.origin !== null) headers.origin = options.origin ?? ORIGIN;
  if (options.cookie) headers.cookie = `mest_session=${options.cookie}`;
  if (options.userAgent) headers["user-agent"] = options.userAgent;
  return Promise.resolve(app.request(`/api/auth${path}`, { method: "POST", headers, body: JSON.stringify(body) }));
}

export const register = (app: Hono, email: string, options?: PostOptions) => post(app, "/register", { email }, options);
export const forgot = (app: Hono, email: string, options?: PostOptions) => post(app, "/forgot", { email }, options);
export const setPassword = (app: Hono, token: string, password: string, options?: PostOptions) =>
  post(app, "/password", { token, password }, options);
export const login = (app: Hono, email: string, password: string, options?: PostOptions) =>
  post(app, "/login", { email, password }, options);

/** The last set-password link test mode kept for an address. */
export async function lastLink(app: Hono, email: string): Promise<string> {
  const res = await app.request(`/api/auth/dev-last-link?email=${encodeURIComponent(email)}`);
  expect(res.status, `a link was sent to ${email}`).toBe(200);
  return ((await res.json()) as { link: string }).link;
}

/** The token from a set-password link: in the fragment, or in the query for links sent before that. */
export function tokenOf(link: string): string {
  const url = new URL(link);
  const token = new URLSearchParams(url.hash.slice(1)).get("token") ?? url.searchParams.get("token");
  if (!token) throw new Error(`no token in ${link}`);
  return token;
}

/** The raw `mest_session` Set-Cookie header of a response. */
export function sessionCookieHeader(res: Response): string {
  const header = res.headers.getSetCookie().find((c) => c.startsWith("mest_session="));
  if (!header) throw new Error("no mest_session cookie");
  return header;
}

/** The cookie value a response set. */
export function sessionCookie(res: Response): string {
  return sessionCookieHeader(res).split(";")[0].slice("mest_session=".length);
}

/**
 * Asks for a link (join, or forgot for an existing account), opens it and
 * sets `password`. Returns the set-password response (200 with `redirect`).
 */
export async function setPasswordByEmail(
  app: Hono,
  email: string,
  password: string,
  options: PostOptions & { via?: "register" | "forgot" } = {},
): Promise<Response> {
  const asked = options.via === "forgot" ? await forgot(app, email, options) : await register(app, email, options);
  expect(asked.status).toBe(202);
  const token = tokenOf(await lastLink(app, email));
  return setPassword(app, token, password, options);
}

/**
 * Holds the advisory lock a per-IP limit takes for `lockIp` (namespace
 * `email-link-ip` or `sign-in-ip`), runs `request` from `requestIp`, and
 * reports whether the request had to wait for the lock. Two addresses that
 * share a bucket must wait on each other; two that do not must not.
 */
export async function waitsOnIpLock(
  pool: Pool,
  namespace: "email-link-ip" | "sign-in-ip",
  lockIp: string,
  request: () => Promise<Response>,
): Promise<{ waited: boolean; status: number }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || ip_bucket($2::inet)::text, 0))", [namespace, lockIp]);
    let settled = false;
    const pending = request().then((res) => {
      settled = true;
      return res;
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    const waited = !settled;
    await client.query("COMMIT");
    const res = await pending;
    return { waited, status: res.status };
  } finally {
    client.release();
  }
}
