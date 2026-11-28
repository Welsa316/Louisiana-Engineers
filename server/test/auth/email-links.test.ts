import { createHash } from "node:crypto";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAuthRoutes } from "../../src/routes/auth";
import { asSystem, createTestDb, testApp, truncateAll, type TestDb } from "../harness";
import { makePerson } from "../policies/fixtures";
import {
  forgot,
  lastLink,
  waitsOnIpLock,
  login,
  ORIGIN,
  register,
  sessionCookie,
  setPassword,
  setPasswordByEmail,
  tokenOf,
} from "./flows";

/**
 * The emailed link (02 section 5.1): join and forgot password send a link to
 * the set-password page, never a sign-in. Both answer the same whether or
 * not the address has an account; the link sets a password once, within 60
 * minutes, and signs that browser in.
 */

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await truncateAll(db.pool);
  await db.pool.query("UPDATE config SET value = '5' WHERE key = 'magic_links_per_hour'");
});

/** The auth routes as the API mounts them, trusting X-Forwarded-For so tests can vary the IP. */
const app = testApp(new Hono().route("/auth", createAuthRoutes({ trustProxy: true })));

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const PASSWORD = "river delta morning";

async function tokenRows() {
  return (
    await db.pool.query<{ email: string; token_hash: string; purpose: string; used_at: Date | null; expires_at: Date; created_at: Date }>(
      "SELECT email::text, token_hash, purpose, used_at, expires_at, created_at FROM auth_tokens ORDER BY created_at",
    )
  ).rows;
}

async function outbox() {
  return (
    await db.pool.query<{ to_email: string; template: string; payload: { link?: string }; notification_id: string | null }>(
      "SELECT to_email::text, template, payload, notification_id FROM email_outbox ORDER BY created_at",
    )
  ).rows;
}

/** An account that already chose a password, the way a member does it. */
async function memberWithPassword(email: string, password = PASSWORD): Promise<void> {
  const res = await setPasswordByEmail(app, email, password);
  expect(res.status).toBe(200);
  await db.pool.query("DELETE FROM email_outbox");
  await db.pool.query("DELETE FROM auth_tokens");
}

/** Everything a response shows a caller who is fishing for accounts. */
async function visible(res: Response) {
  return { status: res.status, body: await res.text(), cookie: res.headers.get("set-cookie") };
}

describe("join and forgot password", () => {
  it("register_enqueues_verify_email_and_stores_hash_only", async () => {
    const res = await register(app, "Layla@Example.test");
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({});

    const link = await lastLink(app, "layla@example.test");
    // The token rides in the fragment, which no browser sends to a server,
    // so it never reaches an edge or access log.
    expect(link.startsWith(`${ORIGIN}/network/set-password#token=`)).toBe(true);
    expect(new URL(link).search).toBe("");
    const token = tokenOf(link);
    // 32 random bytes, base64url without padding.
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // auth_tokens holds the sha256 of the token, never the token itself.
    const rows = await tokenRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].email.toLowerCase()).toBe("layla@example.test");
    expect(rows[0].token_hash).toBe(sha256(token));
    expect(rows[0].purpose).toBe("set-password");
    expect(rows[0].used_at).toBeNull();
    expect(rows[0].expires_at.getTime() - rows[0].created_at.getTime()).toBe(60 * 60 * 1000);
    expect(JSON.stringify((await db.pool.query("SELECT * FROM auth_tokens")).rows)).not.toContain(token);

    // The email is the verify-email template, with the link and no notification row.
    const mail = await outbox();
    expect(mail).toHaveLength(1);
    expect(mail[0].to_email.toLowerCase()).toBe("layla@example.test");
    expect(mail[0].template).toBe("verify-email");
    expect(mail[0].payload.link).toBe(link);
    expect(mail[0].notification_id).toBeNull();

    // Asking for a link creates no account: that waits for the password.
    expect((await db.pool.query("SELECT 1 FROM users")).rowCount).toBe(0);
  });

  it("register_for_an_account_with_a_password_sends_password_reset", async () => {
    await memberWithPassword("owner@example.test");
    expect((await register(app, "OWNER@example.test")).status).toBe(202);
    expect((await outbox()).map((m) => m.template)).toEqual(["password-reset"]);

    // An account with no password yet (from before passwords, or Google) is confirmed as a join.
    await makePerson(db.pool, { email: "older@example.test" });
    expect((await register(app, "older@example.test")).status).toBe(202);
    expect((await outbox()).map((m) => m.template)).toEqual(["password-reset", "verify-email"]);
  });

  it("forgot_sends_a_reset_to_accounts_and_a_join_link_to_new_addresses", async () => {
    await memberWithPassword("has-password@example.test");
    await makePerson(db.pool, { email: "no-password@example.test" });

    for (const email of ["has-password@example.test", "no-password@example.test", "nobody@example.test"]) {
      expect((await forgot(app, email)).status, email).toBe(202);
    }
    const mail = await outbox();
    expect(mail.map((m) => [m.to_email, m.template])).toEqual([
      ["has-password@example.test", "password-reset"],
      ["no-password@example.test", "password-reset"],
      ["nobody@example.test", "verify-email"],
    ]);
    // Someone who never joined still gets in from "Forgot your password?":
    // the link confirms the address, and setting a password creates the
    // account, as Join would. The mail goes only to the address itself.
    expect((await db.pool.query("SELECT 1 FROM users WHERE email = 'nobody@example.test'")).rowCount).toBe(0);
    const token = tokenOf(await lastLink(app, "nobody@example.test"));
    const set = await setPassword(app, token, "a first password here");
    expect(set.status).toBe(200);
    expect(await set.json()).toEqual({ redirect: "/network/onboarding" });
    expect((await db.pool.query("SELECT 1 FROM users WHERE email = 'nobody@example.test'")).rowCount).toBe(1);
  });

  it("register_and_forgot_never_reveal_whether_an_account_exists", async () => {
    await memberWithPassword("known@example.test");
    await makePerson(db.pool, { email: "legacy@example.test" });

    for (const ask of [register, forgot]) {
      const answers = [];
      for (const email of ["known@example.test", "legacy@example.test", "unknown@example.test"]) {
        answers.push(await visible(await ask(app, email, { ip: `198.51.100.${answers.length + 10}` })));
      }
      expect(answers[1], ask.name).toEqual(answers[0]);
      expect(answers[2], ask.name).toEqual(answers[0]);
      expect(answers[0]).toEqual({ status: 202, body: "{}", cookie: null });
    }

    // Even the limit cannot tell them apart: an unknown address on forgot
    // reaches 429 after the same number of requests as a known one.
    await db.pool.query("UPDATE config SET value = '2' WHERE key = 'magic_links_per_hour'");
    await db.pool.query("DELETE FROM auth_tokens");
    let nextIp = 100;
    const statuses = async (email: string) => {
      const seen: number[] = [];
      for (let i = 0; i < 3; i += 1) seen.push((await forgot(app, email, { ip: `192.0.2.${nextIp++}` })).status);
      return seen;
    };
    expect(await statuses("known@example.test")).toEqual([202, 202, 429]);
    expect(await statuses("unknown@example.test")).toEqual([202, 202, 429]);
  });

  it("link_requests_validate_and_check_the_origin", async () => {
    const bad = await register(app, "not-an-address");
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { code: string }).code).toBe("validation");

    for (const path of ["/api/auth/register", "/api/auth/forgot", "/api/auth/password", "/api/auth/login"]) {
      const noOrigin = await app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "a@example.test" }),
      });
      expect(noOrigin.status, path).toBe(403);
      expect(await noOrigin.json()).toEqual({ code: "bad_origin" });
    }
    const foreign = await register(app, "a@example.test", { origin: "https://evil.example" });
    expect(foreign.status).toBe(403);
    expect((await tokenRows()).length).toBe(0);
  });
});

describe("setting a password", () => {
  it("set_password_creates_a_verified_account_and_lands_on_onboarding", async () => {
    await register(app, "New.Member@Example.test");
    const token = tokenOf(await lastLink(app, "new.member@example.test"));
    const res = await setPassword(app, token, PASSWORD, { userAgent: "vitest" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ redirect: "/network/onboarding" });
    expect(res.headers.get("cache-control")).toContain("no-store");
    const cookie = sessionCookie(res);
    expect(cookie).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const users = await db.pool.query<{
      id: string;
      email: string;
      email_verified_at: Date | null;
      password_hash: string | null;
      password_set_at: Date | null;
    }>("SELECT id, email::text, email_verified_at, password_hash, password_set_at FROM users");
    expect(users.rows).toHaveLength(1);
    const user = users.rows[0];
    expect(user.email).toBe("New.Member@Example.test");
    expect(user.email_verified_at).not.toBeNull();
    expect(user.password_set_at).not.toBeNull();
    expect(user.password_hash).toMatch(/^scrypt\$32768\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(user.password_hash).not.toContain(PASSWORD);
    expect((await db.pool.query("SELECT kind FROM profiles WHERE id = $1", [user.id])).rows).toEqual([{ kind: null }]);
    expect((await db.pool.query("SELECT user_agent FROM sessions WHERE user_id = $1", [user.id])).rows).toEqual([
      { user_agent: "vitest" },
    ]);

    // The new password signs in from now on.
    expect((await login(app, "new.member@example.test", PASSWORD)).status).toBe(200);
  });

  it("set_password_token_is_single_use_and_expires_after_60_minutes", async () => {
    await register(app, "once@example.test");
    const token = tokenOf(await lastLink(app, "once@example.test"));
    expect((await setPassword(app, token, PASSWORD)).status).toBe(200);

    const again = await setPassword(app, token, "another long password");
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ code: "link_invalid" });
    expect(again.headers.get("set-cookie")).toBeNull();
    // The second try changed nothing: the first password still works.
    expect((await login(app, "once@example.test", PASSWORD)).status).toBe(200);
    expect((await login(app, "once@example.test", "another long password")).status).toBe(401);

    // A link older than 60 minutes fails; one just inside still works.
    await register(app, "late@example.test");
    const lateToken = tokenOf(await lastLink(app, "late@example.test"));
    await register(app, "in-time@example.test");
    const inTimeToken = tokenOf(await lastLink(app, "in-time@example.test"));
    const age = async (value: string, interval: string) =>
      asSystem(db.pool, (client) =>
        client.query(
          `UPDATE auth_tokens SET created_at = created_at - $2::interval, expires_at = expires_at - $2::interval
            WHERE token_hash = $1`,
          [sha256(value), interval],
        ),
      );
    await age(lateToken, "60 minutes 1 second");
    await age(inTimeToken, "59 minutes");
    const late = await setPassword(app, lateToken, PASSWORD);
    expect(late.status).toBe(400);
    expect(await late.json()).toEqual({ code: "link_invalid" });
    expect((await db.pool.query("SELECT 1 FROM users WHERE email = 'late@example.test'")).rowCount).toBe(0);
    expect((await setPassword(app, inTimeToken, PASSWORD)).status).toBe(200);

    // Unknown and malformed tokens fail the same way.
    for (const bogus of ["A".repeat(43), "short", "<script>"]) {
      const res = await setPassword(app, bogus, PASSWORD);
      expect(res.status, bogus).toBe(400);
      expect(await res.json(), bogus).toEqual({ code: "link_invalid" });
    }
  });

  it("set_password_rejects_a_short_password_or_the_email_and_keeps_the_link", async () => {
    await register(app, "Careful.Person@example.test");
    const token = tokenOf(await lastLink(app, "careful.person@example.test"));

    for (const password of ["short", "123456789", " ".repeat(9), "x".repeat(201), "careful.person@example.test", " CAREFUL.PERSON@EXAMPLE.TEST "]) {
      const res = await setPassword(app, token, password);
      expect(res.status, password).toBe(400);
      const body = (await res.json()) as { code: string; issues: { path: string[]; message: string }[] };
      expect(body.code, password).toBe("validation");
      expect(body.issues[0].path, password).toEqual(["password"]);
    }
    const asEmail = await setPassword(app, token, "careful.person@example.test");
    expect(((await asEmail.json()) as { issues: { message: string }[] }).issues[0].message).toBe(
      "Choose a password that is not your email address",
    );
    // No account yet and the link still works for a good password, exactly 10 characters.
    expect((await db.pool.query("SELECT 1 FROM users")).rowCount).toBe(0);
    expect((await tokenRows())[0].used_at).toBeNull();
    const ok = await setPassword(app, token, "ten chars!");
    expect(ok.status).toBe(200);
  });

  it("set_password_on_an_existing_account_ends_every_other_session", async () => {
    await memberWithPassword("busy@example.test");
    const elsewhere = sessionCookie(await login(app, "busy@example.test", PASSWORD));
    const another = sessionCookie(await login(app, "busy@example.test", PASSWORD));
    expect((await db.pool.query("SELECT 1 FROM sessions")).rowCount).toBe(3);

    const reset = await setPasswordByEmail(app, "busy@example.test", "a brand new password", { via: "forgot" });
    expect(reset.status).toBe(200);
    expect(await reset.json()).toEqual({ redirect: "/network/onboarding" });
    const fresh = sessionCookie(reset);

    const sessions = await db.pool.query<{ id: string }>("SELECT id FROM sessions");
    expect(sessions.rows.map((r) => r.id)).toEqual([sha256(fresh)]);
    for (const old of [elsewhere, another]) {
      const me = await app.request("/api/auth/me", { headers: { cookie: `mest_session=${old}` } });
      expect(((await me.json()) as { user: unknown }).user).toBeNull();
    }
    // The old password no longer works; the new one does.
    expect((await login(app, "busy@example.test", PASSWORD)).status).toBe(401);
    expect((await login(app, "busy@example.test", "a brand new password")).status).toBe(200);
    // The account is the same one, not a second.
    expect((await db.pool.query("SELECT 1 FROM users")).rowCount).toBe(1);
  });

  it("set_password_retires_the_other_links_still_out_for_the_address", async () => {
    await register(app, "twice@example.test");
    const first = tokenOf(await lastLink(app, "twice@example.test"));
    await register(app, "twice@example.test");
    const second = tokenOf(await lastLink(app, "twice@example.test"));
    expect((await setPassword(app, second, PASSWORD)).status).toBe(200);
    const stale = await setPassword(app, first, "someone else's password");
    expect(stale.status).toBe(400);
    expect(await stale.json()).toEqual({ code: "link_invalid" });
  });

  it("concurrent_submits_of_one_link_set_the_password_once", async () => {
    await register(app, "race@example.test");
    const token = tokenOf(await lastLink(app, "race@example.test"));
    const results = await Promise.all([
      setPassword(app, token, "first long password"),
      setPassword(app, token, "second long password"),
      setPassword(app, token, "third long password"),
    ]);
    expect(results.filter((res) => res.status === 200)).toHaveLength(1);
    expect((await db.pool.query("SELECT 1 FROM sessions")).rowCount).toBe(1);
    expect((await db.pool.query("SELECT 1 FROM users")).rowCount).toBe(1);
  });

  it("an_old_magic_link_lands_on_the_sign_in_screen", async () => {
    const res = await app.request(`/api/auth/callback?token=${"A".repeat(43)}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/network/signin?error=link");
    expect(res.headers.get("set-cookie")).toBeNull();
    // The old endpoints are gone.
    const magic = await app.request("/api/auth/magic-link", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email: "a@example.test" }),
    });
    expect(magic.status).toBe(404);
    const callback = await app.request("/api/auth/callback", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: ORIGIN },
      body: new URLSearchParams({ token: "A".repeat(43) }).toString(),
    });
    expect(callback.status).toBe(404);
  });
});

describe("link limits", () => {
  it("rate_limit_per_email_and_ip", async () => {
    // Five links an hour for one address, from five different IPs.
    for (let i = 0; i < 5; i += 1) {
      const res = await register(app, "busy@example.test", { ip: `198.51.100.${i + 1}` });
      expect(res.status, `link ${i + 1}`).toBe(202);
    }
    const sixth = await register(app, "BUSY@example.test", { ip: "198.51.100.99" });
    expect(sixth.status).toBe(429);
    expect(await sixth.json()).toEqual({ code: "rate_limited" });
    // Forgot password shares the same budget.
    expect((await forgot(app, "busy@example.test", { ip: "198.51.100.98" })).status).toBe(429);

    // Five links an hour from one IP, for five different addresses.
    for (let i = 0; i < 5; i += 1) {
      const res = await register(app, `person${i}@example.test`, { ip: "192.0.2.50" });
      expect(res.status, `ip link ${i + 1}`).toBe(202);
    }
    expect((await register(app, "someone-else@example.test", { ip: "192.0.2.50" })).status).toBe(429);
    expect((await forgot(app, "someone-else@example.test", { ip: "192.0.2.50" })).status).toBe(429);

    // Refused requests store nothing and queue nothing.
    expect((await tokenRows()).length).toBe(10);
    expect((await db.pool.query("SELECT 1 FROM email_outbox")).rowCount).toBe(10);

    // Links older than an hour no longer count.
    await db.pool.query("UPDATE auth_tokens SET created_at = created_at - interval '61 minutes'");
    expect((await register(app, "busy@example.test", { ip: "192.0.2.50" })).status).toBe(202);

    // The limit is the config row, not a constant.
    await db.pool.query("UPDATE config SET value = '1' WHERE key = 'magic_links_per_hour'");
    expect((await register(app, "fresh@example.test", { ip: "192.0.2.99" })).status).toBe(202);
    expect((await register(app, "fresh@example.test", { ip: "192.0.2.98" })).status).toBe(429);
  });

  it("concurrent_requests_from_one_ip_respect_the_ip_limit", async () => {
    // Different addresses take different address locks, so without an IP
    // lock all of these would read the same count and slip through.
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => register(app, `burst${i}@example.test`, { ip: "198.51.100.77" })),
    );
    const statuses = results.map((res) => res.status);
    expect(statuses.filter((status) => status === 202)).toHaveLength(5);
    expect(statuses.filter((status) => status === 429)).toHaveLength(3);
  });

  it("ipv6_addresses_in_one_64_share_the_ip_limit_and_ipv4_does_not_bucket", async () => {
    // Five links from five addresses inside 2001:db8:aa:bb::/64.
    for (let i = 1; i <= 5; i += 1) {
      expect((await register(app, `v6-${i}@example.test`, { ip: `2001:db8:aa:bb::${i}` })).status, `link ${i}`).toBe(202);
    }
    // A sixth address in the same /64 is over the limit; the next /64 is not.
    expect((await register(app, "v6-6@example.test", { ip: "2001:db8:aa:bb:ffff:1:2:3" })).status).toBe(429);
    expect((await register(app, "v6-7@example.test", { ip: "2001:db8:aa:bc::1" })).status).toBe(202);
    // The full address is what is stored.
    const stored = await db.pool.query<{ ip: string }>("SELECT host(ip) AS ip FROM auth_tokens WHERE email = 'v6-1@example.test'");
    expect(stored.rows[0].ip).toBe("2001:db8:aa:bb::1");

    // IPv4 still counts each address on its own.
    for (let i = 1; i <= 5; i += 1) {
      expect((await register(app, `v4-${i}@example.test`, { ip: "192.0.2.60" })).status).toBe(202);
    }
    expect((await register(app, "v4-6@example.test", { ip: "192.0.2.60" })).status).toBe(429);
    expect((await register(app, "v4-7@example.test", { ip: "192.0.2.61" })).status).toBe(202);
  });

  it("the_ip_lock_is_taken_on_the_64_for_ipv6_and_the_address_for_ipv4", async () => {
    // Another address in the same /64 waits for the lock; one in the next /64 does not.
    expect(await waitsOnIpLock(db.pool, "email-link-ip", "2001:db8:99:1::1", () => register(app, "lock-a@example.test", { ip: "2001:db8:99:1::2" }))).toEqual({ waited: true, status: 202 });
    expect(await waitsOnIpLock(db.pool, "email-link-ip", "2001:db8:99:1::1", () => register(app, "lock-b@example.test", { ip: "2001:db8:99:2::1" }))).toEqual({ waited: false, status: 202 });
    // IPv4 neighbours do not share a lock.
    expect(await waitsOnIpLock(db.pool, "email-link-ip", "192.0.2.70", () => register(app, "lock-c@example.test", { ip: "192.0.2.71" }))).toEqual({ waited: false, status: 202 });
  });

  it("concurrent_requests_from_one_ipv6_64_respect_the_limit", async () => {
    // Different addresses in one /64 must take the same lock, or they would
    // all read the same count and slip through together.
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => register(app, `burst6-${i}@example.test`, { ip: `2001:db8:77:1::${i + 1}` })),
    );
    const statuses = results.map((res) => res.status);
    expect(statuses.filter((status) => status === 202)).toHaveLength(5);
    expect(statuses.filter((status) => status === 429)).toHaveLength(3);
  });

  it("spoofed_forwarded_for_entries_cannot_dodge_the_ip_limit", async () => {
    // A client can prepend anything to X-Forwarded-For; the trusted proxy
    // appends the real peer address last. Rotating the leading entries must
    // not create a fresh per-IP bucket.
    for (let i = 0; i < 5; i += 1) {
      const res = await register(app, `spoof${i}@example.test`, { ip: `10.9.8.${i + 1}, 198.51.100.200` });
      expect(res.status, `link ${i + 1}`).toBe(202);
    }
    expect((await register(app, "spoof-last@example.test", { ip: "10.9.8.77, 198.51.100.200" })).status).toBe(429);
  });

  it("ip_is_read_from_x_forwarded_for_only_behind_a_trusted_proxy", async () => {
    const ipOf = async (email: string) =>
      (await db.pool.query<{ ip: string | null }>("SELECT host(ip) AS ip FROM auth_tokens WHERE email = $1", [email])).rows[0].ip;

    const direct = testApp(new Hono().route("/auth", createAuthRoutes({ trustProxy: false })));
    expect((await register(direct, "direct@example.test", { ip: "192.0.2.1" })).status).toBe(202);
    expect(await ipOf("direct@example.test")).not.toBe("192.0.2.1");

    // One trusted proxy (the default): the entry it appended, the last one.
    await register(app, "proxied@example.test", { ip: "192.0.2.2, 10.0.0.1" });
    expect(await ipOf("proxied@example.test")).toBe("10.0.0.1");

    // Two trusted proxies: the second entry from the right.
    const twoHops = testApp(new Hono().route("/auth", createAuthRoutes({ trustProxy: true, trustProxyHops: 2 })));
    await register(twoHops, "two-hops@example.test", { ip: "6.6.6.6, 192.0.2.3, 10.0.0.1" });
    expect(await ipOf("two-hops@example.test")).toBe("192.0.2.3");
  });
});

describe("test-only routes", () => {
  it("dev_routes_absent_outside_test", async () => {
    for (const nodeEnv of ["development", "production"] as const) {
      const prod = testApp(new Hono().route("/auth", createAuthRoutes({ nodeEnv })));
      const devLogin = await prod.request("/api/auth/dev-login", {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({ email: "dev@example.test" }),
      });
      expect(devLogin.status, nodeEnv).toBe(404);
      expect(await devLogin.json()).toEqual({ code: "not_found" });
      expect((await prod.request("/api/auth/dev-last-link?email=dev@example.test")).status, nodeEnv).toBe(404);
    }
    expect((await db.pool.query("SELECT 1 FROM users")).rowCount).toBe(0);

    // In test mode (the default under vitest) both exist.
    const devLogin = await app.request("/api/auth/dev-login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "dev@example.test" }),
    });
    expect(devLogin.status).toBe(200);
    expect(((await devLogin.json()) as { redirect: string }).redirect).toBe("/network/onboarding");
    expect(devLogin.headers.get("set-cookie")).toContain("mest_session=");
    expect((await app.request("/api/auth/dev-last-link?email=never-asked@example.test")).status).toBe(404);
  });
});
