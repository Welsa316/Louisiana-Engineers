import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { renderTemplate } from "../../src/email/templates/registry";
import "../../src/email/templates/all";
import { createAuthRoutes } from "../../src/routes/auth";
import { asSystem, createTestDb, testApp, truncateAll, type TestDb } from "../harness";
import { forgot, lastLink, login, post, sessionCookie, setPassword, setPasswordByEmail, tokenOf } from "./flows";

/**
 * Changing the sign-in address (Account settings): the request needs the
 * current password, nothing changes until the link sent to the new address
 * is opened, a taken address answers like a free one, and confirming spends
 * the old address's reset links, ends other sessions and tells the old
 * address.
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
  await db.pool.query("UPDATE config SET value = '20' WHERE key = 'magic_links_per_hour'");
  await db.pool.query("UPDATE config SET value = '10' WHERE key = 'sign_in_failures_per_hour'");
  await db.pool.query("UPDATE config SET value = '60' WHERE key = 'sign_in_attempts_per_hour'");
});

const app = testApp(new Hono().route("/auth", createAuthRoutes({ trustProxy: true })));
const PASSWORD = "levee walk at sunrise";

/** An account with a password, signed in; returns its id and session cookie. */
async function member(email: string): Promise<{ id: string; cookie: string }> {
  expect((await setPasswordByEmail(app, email, PASSWORD, { ip: "203.0.113.200" })).status).toBe(200);
  const res = await login(app, email, PASSWORD);
  expect(res.status).toBe(200);
  const id = (await db.pool.query<{ id: string }>("SELECT id FROM users WHERE email = $1", [email])).rows[0].id;
  await db.pool.query("DELETE FROM email_outbox");
  return { id, cookie: sessionCookie(res) };
}

const change = (cookie: string | undefined, email: string, password = PASSWORD) =>
  post(app, "/email-change", { email, password }, { cookie });
const confirm = (token: string, cookie?: string) => post(app, "/email-change/confirm", { token }, { cookie });

async function outbox(): Promise<{ to: string; template: string }[]> {
  const rows = await db.pool.query<{ to: string; template: string }>(
    "SELECT to_email::text AS to, template FROM email_outbox ORDER BY created_at",
  );
  return rows.rows;
}

async function addressOf(id: string): Promise<string | null> {
  return (await db.pool.query<{ email: string | null }>("SELECT email::text AS email FROM users WHERE id = $1", [id])).rows[0].email;
}

describe("the account's own address", () => {
  it("shows a session its own address and whether it has a password, and nobody else", async () => {
    const { cookie } = await member("own@example.test");
    expect((await app.request("/api/auth/account")).status).toBe(401);
    const res = await app.request("/api/auth/account", { headers: { cookie: `mest_session=${cookie}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ email: "own@example.test", hasPassword: true });
  });
});

describe("asking to change the sign-in address", () => {
  it("needs a session and the current password, and changes nothing until the link is opened", async () => {
    const { id, cookie } = await member("old@example.test");

    expect((await change(undefined, "new@example.test")).status).toBe(401);
    const empty = await change(cookie, "new@example.test", "");
    expect(empty.status).toBe(400);
    expect(JSON.stringify(await empty.json())).toContain("Enter your current password");
    const wrong = await change(cookie, "new@example.test", "not the password");
    expect(wrong.status).toBe(400);
    expect(JSON.stringify(await wrong.json())).toContain("That is not your current password");
    const same = await change(cookie, "OLD@example.test");
    expect(same.status).toBe(400);
    expect(JSON.stringify(await same.json())).toContain("already your sign-in address");
    expect(await outbox()).toEqual([]);

    const asked = await change(cookie, "new@example.test");
    expect(asked.status).toBe(202);
    expect(JSON.stringify(await asked.json())).not.toContain("example.test");
    expect(await outbox()).toEqual([{ to: "new@example.test", template: "email-change-confirm" }]);
    // Still the old address: it signs in, the new one does not.
    expect(await addressOf(id)).toBe("old@example.test");
    expect((await login(app, "old@example.test", PASSWORD)).status).toBe(200);
    expect((await login(app, "new@example.test", PASSWORD)).status).toBe(401);
  });

  it("answers the same for an address another account uses, and tells only that address", async () => {
    const { id, cookie } = await member("mover@example.test");
    await member("owner@example.test");

    const asked = await change(cookie, "owner@example.test");
    expect(asked.status).toBe(202);
    expect(await asked.json()).toEqual({});
    expect(await outbox()).toEqual([{ to: "owner@example.test", template: "email-change-taken" }]);
    const tokens = await db.pool.query("SELECT 1 FROM auth_tokens WHERE purpose = 'email-change'");
    expect(tokens.rowCount).toBe(0);
    expect(await addressOf(id)).toBe("mover@example.test");
  });

  it("counts wrong passwords against the account's sign-in failure limit", async () => {
    const { cookie } = await member("guessed@example.test");
    await db.pool.query("UPDATE config SET value = '3' WHERE key = 'sign_in_failures_per_hour'");
    for (let i = 0; i < 3; i += 1) expect((await change(cookie, "elsewhere@example.test", `guess ${i}`)).status).toBe(400);
    // Even the right password is refused once the limit is reached.
    expect((await change(cookie, "elsewhere@example.test")).status).toBe(429);
  });
});

describe("confirming the new address", () => {
  it("moves the account, keeps this session, ends the others and tells the old address", async () => {
    const { id, cookie } = await member("before@example.test");
    const other = sessionCookie(await login(app, "before@example.test", PASSWORD));
    expect((await change(cookie, "after@example.test")).status).toBe(202);
    const token = tokenOf(await lastLink(app, "after@example.test"));
    expect(await lastLink(app, "after@example.test")).toContain("/network/confirm-email#token=");
    await db.pool.query("DELETE FROM email_outbox");

    const done = await confirm(token, cookie);
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ signedIn: true });
    expect(await addressOf(id)).toBe("after@example.test");
    expect(await outbox()).toEqual([{ to: "before@example.test", template: "email-changed" }]);

    const sessions = await db.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM sessions WHERE user_id = $1", [id]);
    expect(sessions.rows[0].n).toBe(1);
    expect(other).not.toBe(cookie);

    // The same password now signs in with the new address only.
    expect((await login(app, "after@example.test", PASSWORD)).status).toBe(200);
    expect((await login(app, "before@example.test", PASSWORD)).status).toBe(401);
    // The link worked once.
    expect((await confirm(token, cookie)).status).toBe(400);
  });

  it("opened in a browser not signed in to the account, ends every session", async () => {
    const { id, cookie } = await member("phone@example.test");
    expect((await change(cookie, "laptop@example.test")).status).toBe(202);
    const done = await confirm(tokenOf(await lastLink(app, "laptop@example.test")));
    expect(await done.json()).toEqual({ signedIn: false });
    const sessions = await db.pool.query("SELECT 1 FROM sessions WHERE user_id = $1", [id]);
    expect(sessions.rowCount).toBe(0);
  });

  it("spends a reset link still out for the old address, so it cannot recreate an account there", async () => {
    const { id, cookie } = await member("stale@example.test");
    expect((await forgot(app, "stale@example.test")).status).toBe(202);
    const resetToken = tokenOf(await lastLink(app, "stale@example.test"));

    expect((await change(cookie, "fresh@example.test")).status).toBe(202);
    expect((await confirm(tokenOf(await lastLink(app, "fresh@example.test")), cookie)).status).toBe(200);

    expect((await setPassword(app, resetToken, "a brand new password")).status).toBe(400);
    const accounts = await db.pool.query("SELECT 1 FROM users WHERE email = 'stale@example.test'");
    expect(accounts.rowCount).toBe(0);
    expect(await addressOf(id)).toBe("fresh@example.test");
  });

  it("honours only the latest request, and refuses an address taken since", async () => {
    const { cookie } = await member("chooser@example.test");
    expect((await change(cookie, "first@example.test")).status).toBe(202);
    const first = tokenOf(await lastLink(app, "first@example.test"));
    expect((await change(cookie, "second@example.test")).status).toBe(202);
    const second = tokenOf(await lastLink(app, "second@example.test"));
    expect((await confirm(first, cookie)).status).toBe(400);

    // Someone joins with the second address before the link is opened.
    await member("second-owner@example.test");
    await db.pool.query("UPDATE users SET email = 'second@example.test' WHERE email = 'second-owner@example.test'");
    const taken = await confirm(second, cookie);
    expect(taken.status).toBe(409);
  });

  it("refuses an expired link", async () => {
    const { cookie } = await member("slow@example.test");
    expect((await change(cookie, "later@example.test")).status).toBe(202);
    await db.pool.query("UPDATE auth_tokens SET expires_at = now() - interval '1 minute' WHERE purpose = 'email-change'");
    expect((await confirm(tokenOf(await lastLink(app, "later@example.test")), cookie)).status).toBe(400);
  });
});

describe("what the request leaves behind", () => {
  it("the deletion sweep clears every address the account used or asked for, and leaves another account's alone", async () => {
    const { id, cookie } = await member("first@example.test");
    await member("kept@example.test");
    await login(app, "first@example.test", "a wrong guess");

    // first -> second (confirmed); asks for kept (taken: only kept is told);
    // then asks for third and never confirms.
    expect((await change(cookie, "second@example.test")).status).toBe(202);
    expect((await confirm(tokenOf(await lastLink(app, "second@example.test")), cookie)).status).toBe(200);
    await login(app, "second@example.test", "another wrong guess");
    expect((await change(cookie, "kept@example.test")).status).toBe(202);
    expect((await change(cookie, "third@example.test")).status).toBe(202);

    const left = async () => {
      const r = await db.pool.query<{ what: string; address: string }>(
        `SELECT 'outbox' AS what, to_email::text AS address FROM email_outbox
         UNION ALL SELECT 'attempt', email::text FROM sign_in_attempts
         UNION ALL SELECT 'token', email::text FROM auth_tokens
         ORDER BY 1, 2`,
      );
      return r.rows.map((x) => `${x.what}:${x.address.split("@")[0]}`);
    };
    const before = await left();
    for (const address of ["first", "second", "third"]) {
      expect(before.some((x) => x.endsWith(`:${address}`)), address).toBe(true);
    }

    await asSystem(db.pool, async (client) => {
      const d = await client.query<{ id: string }>(
        `INSERT INTO account_deletions (profile_id, execute_after, previous_visibility)
         VALUES ($1, now() - interval '1 minute', 'public') RETURNING id`,
        [id],
      );
      const done = await client.query<{ ok: boolean }>("SELECT execute_account_deletion($1) AS ok", [d.rows[0].id]);
      expect(done.rows[0].ok).toBe(true);
    });

    const after = await left();
    expect(after.filter((x) => /:(first|second|third)$/.test(x))).toEqual([]);
    // The other account's own rows, and the notice it was sent, stay.
    expect(after).toContain("outbox:kept");
    expect(after).toContain("token:kept");
  });

  it("the notices carry no address and the confirm email expires in 60 minutes", () => {
    const context = { appOrigin: "https://network.example.test" };
    const link = "https://network.example.test/network/confirm-email#token=" + "T".repeat(43);
    const confirmEmail = renderTemplate("email-change-confirm", { link, email: "private@example.test" }, context);
    expect(confirmEmail.text).toContain(link);
    expect(confirmEmail.text).toContain("60 minutes");
    for (const template of ["email-changed", "email-change-taken"]) {
      const notice = renderTemplate(template, { email: "private@example.test", link }, context);
      expect(notice.text).not.toContain("private@example.test");
      expect(notice.text).not.toContain("token=");
    }
  });
});
