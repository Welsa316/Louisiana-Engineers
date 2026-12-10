import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AdminReviewItem } from "@shared/types/admin";
import type { Paged } from "@shared/types/common";
import type { AdminPhoto } from "@shared/types/photos";
import { createSession } from "../../src/auth/session";
import { wrapClient } from "../../src/db/tx";
import { adminRoutes } from "../../src/routes/admin";
import { adminPhotoRoutes } from "../../src/routes/photos";
import { asSystem, createTestDb, testApp, truncateAll, type TestDb } from "../harness";
import { makePerson, newAccount, onboard, professionalPayload } from "../policies/fixtures";

/**
 * An administrator who is also a professional (a mentor, usually) through
 * the API (migration 0027). They never decide anything about their own
 * profile: their review, photo, verified badge, and hiding or restoring it
 * go to another administrator. Their own items stay out of their queues and
 * the "waiting for review" notice about their own submission goes to the
 * others only.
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
  await db.pool.query("UPDATE config SET value = 'false' WHERE key = 'platform_paused'");
});

const ORIGIN = "http://127.0.0.1:8787";

const app = testApp(new Hono().route("/admin", new Hono().route("/", adminRoutes).route("/", adminPhotoRoutes)));

async function call(who: string, method: string, path: string, body?: unknown): Promise<Response> {
  const session = await asSystem(db.pool, (client) => createSession(wrapClient(client), who, null));
  const headers: Record<string, string> = { origin: ORIGIN, cookie: `mest_session=${session.value}` };
  if (body !== undefined) headers["content-type"] = "application/json";
  return app.request(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function json<T>(res: Response, status = 200): Promise<T> {
  const text = await res.text();
  expect(res.status, text).toBe(status);
  return JSON.parse(text) as T;
}

/** Two administrators who mentor nobody, and one who signed up as a mentor and then became an administrator. */
async function people() {
  const other = await makePerson(db.pool, { admin: true, visibility: "hidden", firstName: "Gia" });
  await makePerson(db.pool, { admin: true, visibility: "hidden", firstName: "Gus" });
  const self = await newAccount(db.pool, { firstName: "Sami" });
  await db.pool.query("INSERT INTO admin_roles (profile_id) VALUES ($1)", [self]);
  await onboard(db.pool, self, professionalPayload({ participation: ["directory", "mentoring"] }));
  const review = (await db.pool.query<{ id: string }>("SELECT id FROM profile_reviews WHERE profile_id = $1", [self])).rows[0].id;
  return { other, self, review };
}

async function photoOf(profile: string): Promise<string> {
  const image = Buffer.alloc(512, 7);
  image.set([0xff, 0xd8, 0xff, 0xe0], 0);
  const row = await db.pool.query<{ id: string }>(
    `INSERT INTO profile_photos (profile_id, image, content_type, byte_size, status)
     VALUES ($1, $2, 'image/jpeg', $3, 'pending') RETURNING id`,
    [profile, image, image.byteLength],
  );
  return row.rows[0].id;
}

describe("an administrator's own profile goes to another administrator", () => {
  it("cannot_approve_own_profile_review", async () => {
    const { other, self, review } = await people();

    expect(await json(await call(self, "POST", `/admin/reviews/${review}`, { decision: "approved" }), 409)).toEqual({
      code: "own_profile",
    });
    const after = await db.pool.query("SELECT decision FROM profile_reviews WHERE id = $1", [review]);
    expect(after.rows[0].decision).toBeNull();
    expect((await db.pool.query("SELECT approval_state FROM profiles WHERE id = $1", [self])).rows[0].approval_state).toBe("pending");

    expect((await call(other, "POST", `/admin/reviews/${review}`, { decision: "approved" })).status).toBeLessThan(300);
    expect((await db.pool.query("SELECT approval_state FROM profiles WHERE id = $1", [self])).rows[0].approval_state).toBe("approved");
  });

  it("cannot_open_own_review", async () => {
    const { other, self, review } = await people();
    expect((await call(self, "GET", `/admin/reviews/${review}`)).status).toBe(404);
    expect((await call(other, "GET", `/admin/reviews/${review}`)).status).toBe(200);
  });

  it("cannot_verify_or_unverify_own_affiliation", async () => {
    const { other, self } = await people();
    for (const method of ["work_email", null]) {
      expect(await json(await call(self, "POST", `/admin/profiles/${self}/verified`, { method }), 409)).toEqual({
        code: "own_profile",
      });
    }
    expect((await db.pool.query("SELECT verified FROM professional_details WHERE profile_id = $1", [self])).rows[0].verified).toBe(false);

    expect((await call(other, "POST", `/admin/profiles/${self}/verified`, { method: "work_email" })).status).toBeLessThan(300);
    expect((await db.pool.query("SELECT verified FROM professional_details WHERE profile_id = $1", [self])).rows[0].verified).toBe(true);
  });

  it("cannot_restore_or_hide_own_profile", async () => {
    const { other, self } = await people();
    expect(await json(await call(self, "POST", `/admin/profiles/${self}/hide`), 409)).toEqual({ code: "own_profile" });
    expect((await call(other, "POST", `/admin/profiles/${self}/hide`)).status).toBeLessThan(300);

    expect(await json(await call(self, "POST", `/admin/profiles/${self}/restore`), 409)).toEqual({ code: "own_profile" });
    const hidden = await db.pool.query("SELECT admin_hidden_at IS NOT NULL AS hidden FROM profiles WHERE id = $1", [self]);
    expect(hidden.rows[0].hidden).toBe(true);

    expect((await call(other, "POST", `/admin/profiles/${self}/restore`)).status).toBeLessThan(300);
    const restored = await db.pool.query("SELECT admin_hidden_at IS NOT NULL AS hidden FROM profiles WHERE id = $1", [self]);
    expect(restored.rows[0].hidden).toBe(false);
  });

  it("cannot_approve_own_photo", async () => {
    const { other, self } = await people();
    const photo = await photoOf(self);
    expect(await json(await call(self, "POST", `/admin/photos/${photo}`, { decision: "approved" }), 409)).toEqual({
      code: "own_profile",
    });
    expect((await db.pool.query("SELECT status FROM profile_photos WHERE id = $1", [photo])).rows[0].status).toBe("pending");

    expect((await call(other, "POST", `/admin/photos/${photo}`, { decision: "approved" })).status).toBeLessThan(300);
    expect((await db.pool.query("SELECT status FROM profile_photos WHERE id = $1", [photo])).rows[0].status).toBe("approved");
  });
});

describe("an administrator's own items stay out of their queues", () => {
  it("review_queue_leaves_out_own_review", async () => {
    const { other, self } = await people();
    const someone = await newAccount(db.pool);
    await onboard(db.pool, someone, professionalPayload({ firstName: "Nadia" }));

    const mine = await json<Paged<AdminReviewItem>>(await call(self, "GET", "/admin/reviews?status=pending"));
    expect(mine.items.map((item) => item.profileId)).toEqual([someone]);
    expect(mine.total).toBe(1);
    const theirs = await json<Paged<AdminReviewItem>>(await call(other, "GET", "/admin/reviews?status=pending"));
    expect(theirs.items.map((item) => item.profileId).sort()).toEqual([self, someone].sort());
    expect(theirs.total).toBe(2);

    // Past the end the total still leaves the administrator's own review out.
    const past = await json<Paged<AdminReviewItem>>(await call(self, "GET", "/admin/reviews?status=pending&page=5"));
    expect(past).toEqual({ items: [], total: 1 });
  });

  it("photo_queue_leaves_out_own_photo", async () => {
    const { other, self } = await people();
    const someone = await makePerson(db.pool, { firstName: "Nadia" });
    await photoOf(self);
    await photoOf(someone);

    const mine = await json<Paged<AdminPhoto>>(await call(self, "GET", "/admin/photos?status=pending"));
    expect(mine.items.map((item) => item.profileId)).toEqual([someone]);
    expect(mine.total).toBe(1);
    const theirs = await json<Paged<AdminPhoto>>(await call(other, "GET", "/admin/photos?status=pending"));
    expect(theirs.items.map((item) => item.profileId).sort()).toEqual([self, someone].sort());

    const past = await json<Paged<AdminPhoto>>(await call(self, "GET", "/admin/photos?status=pending&page=5"));
    expect(past).toEqual({ items: [], total: 1 });
  });

  it("own_submission_notifies_only_the_other_administrators", async () => {
    const { other, self } = await people();
    const notified = await db.pool.query<{ recipient_id: string }>(
      "SELECT recipient_id FROM notifications WHERE template = 'profile-submitted'",
    );
    const recipients = notified.rows.map((row) => row.recipient_id);
    expect(recipients).toContain(other);
    expect(recipients).toHaveLength(2);
    expect(recipients).not.toContain(self);
  });
});
