import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ProfileView } from "@shared/types/directory";
import type { OwnProfile } from "@shared/types/me";
import type { RequestDetail } from "@shared/types/requests";
import { createSession } from "../../src/auth/session";
import { wrapClient } from "../../src/db/tx";
import { directoryRoutes } from "../../src/routes/directory";
import { meRoutes } from "../../src/routes/me";
import { profileRoutes } from "../../src/routes/profiles";
import { requestRoutes } from "../../src/routes/requests";
import { asSystem, createTestDb, testApp, truncateAll, type TestDb } from "../harness";
import { newAccount, onboard, professionalPayload, rowsAs, runAs, studentPayload } from "../policies/fixtures";
import { acceptRequest, makeMentor, resetRequestConfig, sendRequest } from "../policies/request-fixtures";

/**
 * LinkedIn and the other links people add (0031): who gets them, and that
 * years of experience is no longer asked for or shown.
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
  await resetRequestConfig(db.pool);
});

const ORIGIN = "http://127.0.0.1:8787";
const LINKEDIN = "https://www.linkedin.com/in/example-person";
const LINKS = ["https://github.com/example-person", "https://example.test/portfolio"];

const app = testApp(
  new Hono()
    .route("/me", meRoutes)
    .route("/profiles", profileRoutes)
    .route("/directory", directoryRoutes)
    .route("/requests", requestRoutes),
);

async function call(userId: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { origin: ORIGIN };
  if (userId) {
    const session = await asSystem(db.pool, async (client) => (await createSession(wrapClient(client), userId, null)).value);
    headers.cookie = `mest_session=${session}`;
  }
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await app.request(`/api${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const approve = (id: string) =>
  asSystem(db.pool, (client) => client.query("UPDATE profiles SET approval_state = 'approved' WHERE id = $1", [id]));

/** A professional who joined through the endpoint and was approved. */
async function joined(overrides: Record<string, unknown> = {}): Promise<string> {
  const id = await newAccount(db.pool);
  const res = await call(id, "POST", "/me/onboarding", professionalPayload(overrides));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  await approve(id);
  return id;
}

describe("years of experience", () => {
  it("a_professional_joins_without_it_and_no_range_is_shown", async () => {
    const id = await newAccount(db.pool);
    expect((await call(id, "POST", "/me/onboarding", professionalPayload())).status).toBe(200);
    await approve(id);

    const profile = await call(null, "GET", `/profiles/${id}`);
    expect(profile.status).toBe(200);
    expect(JSON.stringify(profile.body)).not.toMatch(/experience/i);
    const directory = await call(null, "GET", "/directory");
    expect(directory.body.items).toHaveLength(1);
    expect(JSON.stringify(directory.body.items)).not.toMatch(/experience/i);
    // Nor does the view behind them invent one for a missing number.
    expect(await rowsAs(db.pool, null, "SELECT experience_band FROM directory_entries")).toEqual([{ experience_band: null }]);
  });
});

describe("links on a professional profile", () => {
  it("other_links_are_saved_shown_and_edited_and_linkedin_stays_with_members", async () => {
    const id = await joined({
      linkedinUrl: LINKEDIN,
      links: LINKS,
      contact: { methods: ["mest", "linkedin"], shareWithMembers: ["linkedin"] },
    });
    expect(((await call(id, "GET", "/me/profile")).body as OwnProfile).links).toEqual(LINKS);

    const visitor = await call(null, "GET", `/profiles/${id}`);
    expect((visitor.body as ProfileView).links).toEqual(LINKS);
    expect(JSON.stringify(visitor.body)).not.toContain("linkedin.com");

    const member = await newAccount(db.pool);
    await onboard(db.pool, member, studentPayload());
    expect((await call(member, "GET", `/profiles/${id}/contact`)).body.methods).toEqual([{ method: "linkedin", value: LINKEDIN }]);

    const edited = await call(id, "PATCH", "/me/profile", { links: [LINKS[1]] });
    expect(edited.status).toBe(200);
    expect((edited.body as OwnProfile).links).toEqual([LINKS[1]]);
  });

  it("the_administrator_reviewing_a_profile_sees_the_links_that_will_be_public", async () => {
    const id = await joined({ links: LINKS });
    const { rows } = await db.pool.query("SELECT snapshot FROM profile_reviews WHERE profile_id = $1", [id]);
    expect(rows[0].snapshot.links).toEqual(LINKS);
  });

  it("only_https_links_are_stored", async () => {
    const id = await joined();
    for (const links of [["http://example.test"], ["javascript:alert(1)"], ["https://"]]) {
      expect((await call(id, "PATCH", "/me/profile", { links })).status, links[0]).toBe(400);
      await expect(runAs(db.pool, id, "UPDATE profiles SET links = $1 WHERE id = app_uid()", [links]), links[0]).rejects.toThrow(
        /violates check constraint/,
      );
    }
  });

  it("erasing_an_account_removes_its_links", async () => {
    const id = await joined({ links: LINKS });
    await asSystem(db.pool, (client) => client.query("UPDATE profiles SET anonymized_at = now() WHERE id = $1", [id]));
    const { rows } = await db.pool.query("SELECT links FROM profiles WHERE id = $1", [id]);
    expect(rows[0].links).toEqual([]);
  });
});

describe("links on a mentee's request", () => {
  it("only_the_mentor_asked_sees_them_and_only_while_the_request_is_open", async () => {
    const mentor = await makeMentor(db.pool);
    const otherMentor = await makeMentor(db.pool);
    const mentee = await newAccount(db.pool);
    const join = await call(
      mentee,
      "POST",
      "/me/onboarding",
      studentPayload({ linkedinUrl: LINKEDIN, websiteUrl: "https://example.test/me", links: LINKS }),
    );
    expect(join.status).toBe(200);
    const request = await sendRequest(db.pool, mentee, mentor);

    const seen = (await call(mentor, "GET", `/requests/${request}`)).body as RequestDetail;
    expect(seen.mentee).toMatchObject({ linkedinUrl: LINKEDIN, websiteUrl: "https://example.test/me", links: LINKS });

    // Another mentor gets neither the request nor the link behind it.
    expect((await call(otherMentor, "GET", `/requests/${request}`)).status).toBe(404);
    expect(await rowsAs(db.pool, otherMentor, "SELECT mentee_linkedin($1) AS url", [request])).toEqual([{ url: null }]);
    expect(await rowsAs(db.pool, null, "SELECT mentee_linkedin($1) AS url", [request])).toEqual([{ url: null }]);

    await acceptRequest(db.pool, mentor, request);
    expect(((await call(mentor, "GET", `/requests/${request}`)).body as RequestDetail).mentee?.linkedinUrl).toBe(LINKEDIN);

    await runAs(db.pool, mentor, "SELECT complete_relationship($1)", [request]);
    expect(await rowsAs(db.pool, mentor, "SELECT mentee_linkedin($1) AS url", [request])).toEqual([{ url: null }]);
  });
});
