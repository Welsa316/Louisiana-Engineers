import { createHash } from "node:crypto";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../src/auth/password";
import { signInWithPassword } from "../../src/auth/password-login";
import { createAuthRoutes } from "../../src/routes/auth";
import { asSystem, asUser, createTestDb, testApp, truncateAll, type TestDb } from "../harness";
import { makePerson } from "../policies/fixtures";
import { lastLink, login, post, sessionCookie, setPassword, setPasswordByEmail, tokenOf, waitsOnIpLock } from "./flows";

/**
 * Passwords (02 section 5.1): scrypt hashing, email and password sign-in
 * with one answer for every failure, the hourly failure limit, and where the
 * hash may never go (app_user, a deleted account).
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
  await db.pool.query("UPDATE config SET value = '10' WHERE key = 'sign_in_failures_per_hour'");
  await db.pool.query("UPDATE config SET value = '60' WHERE key = 'sign_in_attempts_per_hour'");
  await db.pool.query("UPDATE config SET value = '20' WHERE key = 'magic_links_per_hour'");
});

const app = testApp(new Hono().route("/auth", createAuthRoutes({ trustProxy: true })));
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const PASSWORD = "levee walk at sunrise";

async function member(email: string, password = PASSWORD): Promise<string> {
  const res = await setPasswordByEmail(app, email, password, { ip: "203.0.113.200" });
  expect(res.status).toBe(200);
  return (await db.pool.query<{ id: string }>("SELECT id FROM users WHERE email = $1", [email])).rows[0].id;
}

async function attempts(): Promise<number> {
  return (await db.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM sign_in_attempts")).rows[0].n;
}

async function failures(): Promise<number> {
  return (await db.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM sign_in_attempts WHERE NOT succeeded")).rows[0].n;
}

/** Records `n` successful sign-ins an hour ago or less, as if they had happened. */
async function pastSuccesses(n: number, email: (i: number) => string, ip: (i: number) => string | null): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    await db.pool.query("INSERT INTO sign_in_attempts (email, ip, succeeded) VALUES ($1, $2::inet, true)", [email(i), ip(i)]);
  }
}

describe("password hashing", () => {
  it("hash_round_trips_and_refuses_a_wrong_password", async () => {
    const stored = await hashPassword("correct horse battery");
    const [scheme, n, r, p, salt, key] = stored.split("$");
    expect([scheme, n, r, p]).toEqual(["scrypt", "32768", "8", "1"]);
    expect(Buffer.from(salt, "base64")).toHaveLength(16);
    expect(Buffer.from(key, "base64")).toHaveLength(64);

    expect(await verifyPassword("correct horse battery", stored)).toBe(true);
    expect(await verifyPassword("correct horse batterY", stored)).toBe(false);
    expect(await verifyPassword("", stored)).toBe(false);
    // A fresh salt every time: the same password never hashes the same.
    const again = await hashPassword("correct horse battery");
    expect(again).not.toBe(stored);
    expect(await verifyPassword("correct horse battery", again)).toBe(true);
    // The same characters typed another way (NFC and NFD) compare equal.
    expect(await verifyPassword("café au lait!", await hashPassword("café au lait!"))).toBe(true);
  });

  it("a_missing_hash_still_costs_a_full_scrypt", async () => {
    // Timing must not tell an unknown address from a wrong password. Medians
    // of a few runs, compared loosely: scrypt takes tens of milliseconds, an
    // early return takes none.
    const stored = await hashPassword("a real password here");
    await verifyPassword("warm up the dummy", null);
    const median = async (stored: string | null) => {
      const times: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        const start = performance.now();
        await verifyPassword("some guess or other", stored);
        times.push(performance.now() - start);
      }
      return times.sort((a, b) => a - b)[2];
    };
    const real = await median(stored);
    const missing = await median(null);
    expect(real).toBeGreaterThan(5);
    expect(missing).toBeGreaterThan(real * 0.5);
  });

  it("no_hash_or_an_unreadable_one_never_matches", async () => {
    for (const stored of [null, undefined, "", "plain text", "scrypt$1$1$1$AAAA$AAAA", "bcrypt$10$abc"]) {
      expect(await verifyPassword("anything at all", stored), String(stored)).toBe(false);
    }
  });
});

describe("password sign-in", () => {
  it("login_signs_in_and_lands_on_the_right_page", async () => {
    const id = await member("Sumaya@Example.test");
    await db.pool.query("UPDATE users SET last_sign_in_at = now() - interval '3 days' WHERE id = $1", [id]);

    const res = await login(app, "sumaya@example.test", PASSWORD, { userAgent: "vitest" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ redirect: "/network/onboarding" });
    const cookie = sessionCookie(res);
    const session = await db.pool.query<{ user_id: string }>("SELECT user_id FROM sessions WHERE id = $1", [sha256(cookie)]);
    expect(session.rows).toEqual([{ user_id: id }]);
    const me = await app.request("/api/auth/me", { headers: { cookie: `mest_session=${cookie}` } });
    expect(((await me.json()) as { user: { id: string } }).user.id).toBe(id);

    const signedIn = await db.pool.query<{ recent: boolean }>(
      "SELECT last_sign_in_at > now() - interval '1 minute' AS recent FROM users WHERE id = $1",
      [id],
    );
    expect(signedIn.rows[0].recent).toBe(true);
    // A success counts as an attempt, never as a failure.
    expect(await failures()).toBe(0);
    expect(await attempts()).toBe(1);

    // Signing in again rotates this browser's session.
    const again = await login(app, "sumaya@example.test", PASSWORD, { cookie });
    expect((await db.pool.query("SELECT 1 FROM sessions WHERE id = $1", [sha256(cookie)])).rowCount).toBe(0);
    expect(sessionCookie(again)).not.toBe(cookie);

    // An onboarded member goes home.
    await db.pool.query("UPDATE profiles SET kind = 'student' WHERE id = $1", [id]);
    expect(await (await login(app, "sumaya@example.test", PASSWORD)).json()).toEqual({ redirect: "/network/me" });
  });

  it("every_failure_answers_the_same_401", async () => {
    await member("has-password@example.test");
    await makePerson(db.pool, { email: "no-password@example.test" });

    const seen = [];
    for (const [email, password] of [
      ["has-password@example.test", "not the password"],
      ["no-password@example.test", PASSWORD],
      ["nobody@example.test", PASSWORD],
    ]) {
      const res = await login(app, email, password);
      seen.push({ status: res.status, body: await res.text(), cookie: res.headers.get("set-cookie") });
    }
    expect(seen[0]).toEqual({ status: 401, body: JSON.stringify({ code: "bad_credentials" }), cookie: null });
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
    expect((await db.pool.query("SELECT 1 FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email <> 'has-password@example.test')")).rowCount).toBe(0);

    // An empty password is a validation error, not a guess.
    const empty = await login(app, "has-password@example.test", "");
    expect(empty.status).toBe(400);
  });

  it("failures_are_limited_per_address", async () => {
    await member("target@example.test");
    // Ten wrong guesses an hour for one address, from ten networks.
    for (let i = 0; i < 10; i += 1) {
      expect((await login(app, "target@example.test", `guess number ${i}`, { ip: `198.51.100.${i + 1}` })).status, `guess ${i}`).toBe(401);
    }
    // The eleventh is refused before the password is checked, even the right one.
    const locked = await login(app, "TARGET@example.test", PASSWORD, { ip: "198.51.100.99" });
    expect(locked.status).toBe(429);
    expect(await locked.json()).toEqual({ code: "rate_limited" });
    expect(locked.headers.get("set-cookie")).toBeNull();
    expect(await attempts()).toBe(10);

    // Failures older than an hour no longer count.
    await db.pool.query("UPDATE sign_in_attempts SET created_at = created_at - interval '61 minutes'");
    expect((await login(app, "target@example.test", PASSWORD, { ip: "198.51.100.99" })).status).toBe(200);

    // The limit is the config row, not a constant.
    await db.pool.query("UPDATE config SET value = '3' WHERE key = 'sign_in_failures_per_hour'");
    for (let i = 0; i < 3; i += 1) await login(app, "target@example.test", "wrong again", { ip: `192.0.2.${i + 1}` });
    expect((await login(app, "target@example.test", PASSWORD, { ip: "192.0.2.9" })).status).toBe(429);
  });

  it("failures_are_limited_per_network_address", async () => {
    await member("someone@example.test");
    // Ten guesses from one network, each at a different address.
    for (let i = 0; i < 10; i += 1) {
      expect((await login(app, `person${i}@example.test`, "some password", { ip: "192.0.2.50" })).status).toBe(401);
    }
    expect((await login(app, "someone@example.test", PASSWORD, { ip: "192.0.2.50" })).status).toBe(429);
    // The address itself is not locked from elsewhere.
    expect((await login(app, "someone@example.test", PASSWORD, { ip: "192.0.2.51" })).status).toBe(200);

    // Guesses sent all at once are counted while they are in flight.
    const burst = await Promise.all(
      Array.from({ length: 14 }, (_, i) => login(app, `burst${i}@example.test`, "some password", { ip: "198.51.100.77" })),
    );
    const statuses = burst.map((res) => res.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(10);
    expect(statuses.filter((s) => s === 429)).toHaveLength(4);
  });

  it("every_attempt_counts_toward_an_overall_ceiling", async () => {
    await member("busy-hands@example.test");
    await db.pool.query("UPDATE config SET value = '10' WHERE key = 'sign_in_attempts_per_hour'");
    // A low failure limit, to show that successes never count as failures.
    await db.pool.query("UPDATE config SET value = '3' WHERE key = 'sign_in_failures_per_hour'");

    // Per address: one real sign-in, eight more recorded, then the tenth, all successful.
    expect((await login(app, "busy-hands@example.test", PASSWORD, { ip: "198.51.100.1" })).status).toBe(200);
    expect((await db.pool.query("SELECT succeeded FROM sign_in_attempts")).rows).toEqual([{ succeeded: true }]);
    await pastSuccesses(8, () => "busy-hands@example.test", (i) => `198.51.100.${i + 10}`);
    expect((await login(app, "busy-hands@example.test", PASSWORD, { ip: "198.51.100.2" })).status).toBe(200);
    expect(await failures()).toBe(0);
    const capped = await login(app, "busy-hands@example.test", PASSWORD, { ip: "198.51.100.99" });
    expect(capped.status).toBe(429);
    expect(capped.headers.get("set-cookie")).toBeNull();
    // Refused before the attempt is even recorded.
    expect(await attempts()).toBe(10);

    // Per network address: ten successes from one IP, for other accounts.
    await member("same-network@example.test");
    await pastSuccesses(10, (i) => `other${i}@example.test`, () => "192.0.2.80");
    expect((await login(app, "same-network@example.test", PASSWORD, { ip: "192.0.2.80" })).status).toBe(429);
    expect((await login(app, "same-network@example.test", PASSWORD, { ip: "192.0.2.81" })).status).toBe(200);

    // Successes older than an hour no longer count.
    await db.pool.query("UPDATE sign_in_attempts SET created_at = created_at - interval '61 minutes'");
    expect((await login(app, "busy-hands@example.test", PASSWORD, { ip: "198.51.100.99" })).status).toBe(200);
  });

  it("ipv6_addresses_in_one_64_share_the_failure_limit_and_ipv4_does_not_bucket", async () => {
    await member("v6-member@example.test");
    await db.pool.query("UPDATE config SET value = '3' WHERE key = 'sign_in_failures_per_hour'");
    for (let i = 1; i <= 3; i += 1) {
      expect((await login(app, `v6-guess${i}@example.test`, "a guess here", { ip: `2001:db8:5:6::${i}` })).status).toBe(401);
    }
    // Another address in the same /64 is held back; the next /64 is not.
    expect((await login(app, "v6-member@example.test", PASSWORD, { ip: "2001:db8:5:6:abcd:ef01:2345:6789" })).status).toBe(429);
    expect((await login(app, "v6-member@example.test", PASSWORD, { ip: "2001:db8:5:7::1" })).status).toBe(200);

    // IPv4 still counts each address on its own.
    for (let i = 1; i <= 3; i += 1) {
      expect((await login(app, `v4-guess${i}@example.test`, "a guess here", { ip: "192.0.2.10" })).status).toBe(401);
    }
    expect((await login(app, "v6-member@example.test", PASSWORD, { ip: "192.0.2.10" })).status).toBe(429);
    expect((await login(app, "v6-member@example.test", PASSWORD, { ip: "192.0.2.11" })).status).toBe(200);
  });

  it("the_sign_in_ip_lock_is_taken_on_the_64_for_ipv6", async () => {
    await member("locking@example.test");
    const tryIt = (ip: string) => () => login(app, "locking@example.test", PASSWORD, { ip });
    expect(await waitsOnIpLock(db.pool, "sign-in-ip", "2001:db8:42:1::1", tryIt("2001:db8:42:1::abcd"))).toEqual({ waited: true, status: 200 });
    expect(await waitsOnIpLock(db.pool, "sign-in-ip", "2001:db8:42:1::1", tryIt("2001:db8:42:2::1"))).toEqual({ waited: false, status: 200 });
    expect(await waitsOnIpLock(db.pool, "sign-in-ip", "192.0.2.90", tryIt("192.0.2.91"))).toEqual({ waited: false, status: 200 });
  });

  it("a_reset_during_a_sign_in_keeps_that_sign_in_from_starting_a_session", async () => {
    const id = await member("raced@example.test");
    // The password is checked, then the owner resets it before the session starts.
    const result = await signInWithPassword(
      { email: "raced@example.test", password: PASSWORD, ip: "203.0.113.50" },
      {},
      {
        afterCheck: async () => {
          const reset = await setPasswordByEmail(app, "raced@example.test", "a different password", { via: "forgot", ip: "203.0.113.51" });
          expect(reset.status).toBe(200);
        },
      },
    );
    expect(result).toEqual({ ok: false, reason: "bad_credentials" });
    // Only the reset's own session exists.
    expect((await db.pool.query("SELECT 1 FROM sessions WHERE user_id = $1", [id])).rowCount).toBe(1);
    // The attempt was never marked a success (the reset cleared it as a failure).
    expect((await db.pool.query("SELECT 1 FROM sign_in_attempts WHERE succeeded")).rowCount).toBe(0);
  });

  it("setting_a_password_clears_the_failures_for_that_address", async () => {
    await member("locked-out@example.test");
    expect((await login(app, "locked-out@example.test", PASSWORD, { ip: "198.51.100.40" })).status).toBe(200);
    for (let i = 0; i < 10; i += 1) await login(app, "locked-out@example.test", "wrong guess here", { ip: `198.51.100.${i + 1}` });
    expect((await login(app, "locked-out@example.test", PASSWORD, { ip: "198.51.100.50" })).status).toBe(429);

    const reset = await setPasswordByEmail(app, "locked-out@example.test", "my new password", { via: "forgot", ip: "198.51.100.60" });
    expect(reset.status).toBe(200);
    // The failures went; the earlier success still counts toward the overall ceiling.
    expect(await failures()).toBe(0);
    expect((await db.pool.query("SELECT 1 FROM sign_in_attempts WHERE succeeded")).rowCount).toBe(1);
    expect((await login(app, "locked-out@example.test", "my new password", { ip: "198.51.100.50" })).status).toBe(200);
  });
});

describe("where the hash never goes", () => {
  it("app_user_cannot_read_the_password_columns_or_the_attempts", async () => {
    const id = await member("private@example.test");
    for (const sql of [
      "SELECT password_hash FROM users",
      "SELECT password_set_at FROM users",
      "SELECT id FROM users",
      "SELECT * FROM sign_in_attempts",
    ]) {
      await expect(asUser(db.pool, id, (client) => client.query(sql)), sql).rejects.toThrow(/permission denied/);
    }
    // Not even an administrator's session can.
    const admin = await makePerson(db.pool, { admin: true });
    await expect(asUser(db.pool, admin, (client) => client.query("SELECT password_hash FROM users"))).rejects.toThrow(
      /permission denied/,
    );
  });

  it("the_deletion_sweep_clears_the_password", async () => {
    const id = await member("leaving@example.test");
    await login(app, "leaving@example.test", "a wrong password");
    expect(await attempts()).toBe(1);

    await asSystem(db.pool, async (client) => {
      const d = await client.query<{ id: string }>(
        `INSERT INTO account_deletions (profile_id, execute_after, previous_visibility)
         VALUES ($1, now() - interval '1 minute', 'public') RETURNING id`,
        [id],
      );
      const done = await client.query<{ ok: boolean }>("SELECT execute_account_deletion($1) AS ok", [d.rows[0].id]);
      expect(done.rows[0].ok).toBe(true);
    });

    const row = await db.pool.query<{ email: string | null; password_hash: string | null; password_set_at: Date | null }>(
      "SELECT email, password_hash, password_set_at FROM users WHERE id = $1",
      [id],
    );
    expect(row.rows).toEqual([{ email: null, password_hash: null, password_set_at: null }]);
    expect(await attempts()).toBe(0);
    expect((await login(app, "leaving@example.test", PASSWORD)).status).toBe(401);
  });

  it("changing_an_address_keeps_the_password", async () => {
    // The trigger fires only when the address goes, not on any other update.
    const id = await member("stays@example.test");
    await db.pool.query("UPDATE users SET email = 'moved@example.test', last_sign_in_at = now() WHERE id = $1", [id]);
    const row = await db.pool.query<{ has: boolean }>("SELECT password_hash IS NOT NULL AS has FROM users WHERE id = $1", [id]);
    expect(row.rows[0].has).toBe(true);
    expect((await login(app, "moved@example.test", PASSWORD)).status).toBe(200);
  });
});

describe("changing a password while signed in", () => {
  it("password_link_needs_a_session_and_goes_to_the_accounts_own_address", async () => {
    await member("changer@example.test");
    const signedIn = await login(app, "changer@example.test", PASSWORD);
    const cookie = sessionCookie(signedIn);

    // Without a session there is no account to send to.
    expect((await post(app, "/password-link", {})).status).toBe(401);

    const before = (await db.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM auth_tokens WHERE email = 'changer@example.test'"))
      .rows[0].n;
    const asked = await post(app, "/password-link", {}, { cookie });
    expect(asked.status).toBe(202);
    // The address never comes back to the browser.
    expect(JSON.stringify(await asked.json())).not.toContain("example.test");
    const after = (await db.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM auth_tokens WHERE email = 'changer@example.test'"))
      .rows[0].n;
    expect(after).toBe(before + 1);

    // The link it sent sets a new password, and the old one stops working.
    const token = tokenOf(await lastLink(app, "changer@example.test"));
    expect((await setPassword(app, token, "a new river password")).status).toBe(200);
    expect((await login(app, "changer@example.test", "a new river password")).status).toBe(200);
    expect((await login(app, "changer@example.test", PASSWORD)).status).toBe(401);
  });
});
