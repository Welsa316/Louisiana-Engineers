import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AdminReviewDetail } from "@shared/types/admin";
import type { Paged } from "@shared/types/common";
import type { AdminPhoto } from "@shared/types/photos";
import { createSession } from "../../src/auth/session";
import { wrapClient } from "../../src/db/tx";
import { adminRoutes } from "../../src/routes/admin";
import { adminPhotoRoutes } from "../../src/routes/photos";
import { profileRoutes } from "../../src/routes/profiles";
import { asAdmin, asSystem, asUser, createTestDb, testApp, truncateAll, type TestDb } from "../harness";
import { makePerson, newAccount, onboard, professionalPayload } from "../policies/fixtures";
import { makeMentor, makeStudent, sendRequest } from "../policies/request-fixtures";

/**
 * An administrator who mentors reads ordinary pages as a mentor does
 * (migration 0028). Their wider reads apply only from the admin screens,
 * where the API sets `app.admin_context`; on the profile pages they see a
 * student only once that student contacts them, and never a profile that is
 * not listed. The admin screens still read everything in their regions.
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

const app = testApp(
  new Hono()
    .route("/profiles", profileRoutes)
    .route("/admin", new Hono().route("/", adminRoutes).route("/", adminPhotoRoutes)),
);

async function call(who: string, method: string, path: string): Promise<Response> {
  const session = await asSystem(db.pool, (client) => createSession(wrapClient(client), who, null));
  return app.request(`/api${path}`, { method, headers: { origin: ORIGIN, cookie: `mest_session=${session.value}` } });
}

async function json<T>(res: Response, status = 200): Promise<T> {
  const text = await res.text();
  expect(res.status, text).toBe(status);
  return JSON.parse(text) as T;
}

/** An administrator who mentors, a second administrator, and a mentor who is not an administrator. */
async function people() {
  const adminMentor = await makeMentor(db.pool, { admin: true, firstName: "Amal" });
  await makePerson(db.pool, { admin: true, visibility: "hidden", firstName: "Gus" });
  const mentor = await makeMentor(db.pool, { firstName: "Malik" });
  return { adminMentor, mentor };
}

async function pendingPhotoOf(profile: string): Promise<string> {
  const image = Buffer.alloc(512, 7);
  image.set([0xff, 0xd8, 0xff, 0xe0], 0);
  const row = await db.pool.query<{ id: string }>(
    `INSERT INTO profile_photos (profile_id, image, content_type, byte_size, status)
     VALUES ($1, $2, 'image/jpeg', $3, 'pending') RETURNING id`,
    [profile, image, image.byteLength],
  );
  return row.rows[0].id;
}

describe("on ordinary pages an administrator who mentors reads as a mentor", () => {
  it("student_who_never_wrote_is_not_found", async () => {
    const { adminMentor, mentor } = await people();
    const student = await makeStudent(db.pool, { firstName: "Yusuf" });

    expect((await call(mentor, "GET", `/profiles/${student}`)).status).toBe(404);
    expect((await call(adminMentor, "GET", `/profiles/${student}`)).status).toBe(404);
  });

  it("student_who_sent_a_request_is_visible", async () => {
    const { adminMentor } = await people();
    const student = await makeStudent(db.pool, { firstName: "Yusuf" });
    await sendRequest(db.pool, student, adminMentor);

    const view = await json<{ id: string }>(await call(adminMentor, "GET", `/profiles/${student}`));
    expect(view.id).toBe(student);
  });

  it("unlisted_professional_and_contact_are_not_found", async () => {
    const { adminMentor, mentor } = await people();
    const hidden = await makeMentor(db.pool, { visibility: "hidden", firstName: "Hana" });

    for (const viewer of [mentor, adminMentor]) {
      expect((await call(viewer, "GET", `/profiles/${hidden}`)).status, viewer).toBe(404);
      expect((await call(viewer, "GET", `/profiles/${hidden}/contact`)).status, viewer).toBe(404);
    }
  });

  it("student_details_and_pending_photos_stay_out_of_member_reads", async () => {
    const { adminMentor } = await people();
    const student = await makeStudent(db.pool, { firstName: "Yusuf" });
    const listed = await makeMentor(db.pool, { firstName: "Rana" });
    await pendingPhotoOf(listed);

    const asMember = await asUser(db.pool, adminMentor, async (client) => ({
      details: (await client.query("SELECT profile_id FROM student_details")).rows,
      studentRow: (await client.query("SELECT id FROM profiles WHERE id = $1", [student])).rows,
      photos: (await client.query("SELECT status FROM profile_photos WHERE profile_id = $1", [listed])).rows,
    }));
    expect(asMember).toEqual({ details: [], studentRow: [], photos: [] });

    const fromAdminScreens = await asAdmin(db.pool, adminMentor, async (client) => ({
      details: (await client.query("SELECT profile_id FROM student_details")).rows,
      studentRow: (await client.query("SELECT id FROM profiles WHERE id = $1", [student])).rows,
      photos: (await client.query("SELECT status FROM profile_photos WHERE profile_id = $1", [listed])).rows,
    }));
    expect(fromAdminScreens).toEqual({
      details: [{ profile_id: student }],
      studentRow: [{ id: student }],
      photos: [{ status: "pending" }],
    });
  });
});

describe("the admin screens still read everything in the administrator's regions", () => {
  it("review_and_photo_queues_still_open", async () => {
    const { adminMentor } = await people();
    const pending = await newAccount(db.pool);
    await onboard(db.pool, pending, professionalPayload({ firstName: "Nadia" }));
    const review = (await db.pool.query<{ id: string }>("SELECT id FROM profile_reviews WHERE profile_id = $1", [pending])).rows[0].id;
    const listed = await makeMentor(db.pool, { firstName: "Rana" });
    const photo = await pendingPhotoOf(listed);

    const detail = await json<AdminReviewDetail>(await call(adminMentor, "GET", `/admin/reviews/${review}`));
    expect(detail.profileId).toBe(pending);
    expect(detail.lastName).not.toBeNull();
    const photos = await json<Paged<AdminPhoto>>(await call(adminMentor, "GET", "/admin/photos?status=pending"));
    expect(photos.items.map((p) => p.id)).toEqual([photo]);
    expect((await call(adminMentor, "GET", `/admin/photos/${photo}/image`)).status).toBe(200);
  });
});
