import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AdminEvent, AdminRsvp, PublicEvent, RsvpEvent } from "@shared/types/events";
import { createSession } from "../../src/auth/session";
import { wrapClient } from "../../src/db/tx";
import { createAdminEventRoutes, createEventRoutes } from "../../src/routes/events";
import { rsvpsCsv } from "../../src/services/events";
import { asSystem, asUser, createTestDb, testApp, truncateAll, type TestDb } from "../harness";
import { makePerson } from "../policies/fixtures";

/**
 * Events and their public RSVP links (migration 0025): administrators make
 * and manage events; anyone with the link answers going, maybe or not going
 * with a name, an email and a guest count, and no account. Links never
 * close by themselves.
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
  cookies.clear();
});

const ORIGIN = "http://127.0.0.1:8787";
const app = testApp(
  new Hono().route("/events", createEventRoutes({ trustProxy: true, trustProxyHops: 1 })).route("/admin", createAdminEventRoutes()),
);

const cookies = new Map<string, string>();
async function cookieFor(userId: string): Promise<string> {
  const known = cookies.get(userId);
  if (known) return known;
  const value = await asSystem(db.pool, async (client) => (await createSession(wrapClient(client), userId, null)).value);
  cookies.set(userId, value);
  return value;
}

interface Answer {
  status: number;
  headers: Headers;
  text: string;
  body: any;
}

async function call(
  userId: string | null,
  method: string,
  path: string,
  options: { body?: unknown; ip?: string; origin?: string | null; form?: FormData } = {},
): Promise<Answer> {
  const headers: Record<string, string> = { "x-forwarded-for": options.ip ?? "203.0.113.9" };
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  if (origin) headers.origin = origin;
  if (userId) headers.cookie = `mest_session=${await cookieFor(userId)}`;
  let body: FormData | string | undefined;
  if (options.form) body = options.form;
  else if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const res = await app.request(`/api${path}`, { method, headers, body });
  const text = await res.text();
  const json = (res.headers.get("content-type") ?? "").startsWith("application/json") && text ? JSON.parse(text) : null;
  return { status: res.status, headers: res.headers, text, body: json };
}

const HIKE = {
  title: "Hike & Canoeing",
  date: "2030-11-21",
  time: "10:00 AM",
  location: "City Park, New Orleans",
  format: "Social",
  description: "A relaxed morning outdoors with your local STEM community.",
  published: true,
};

async function makeAdmin(): Promise<string> {
  return makePerson(db.pool, { admin: true });
}

async function createEvent(adminId: string, fields: Partial<typeof HIKE> = {}): Promise<AdminEvent> {
  const res = await call(adminId, "POST", "/admin/events", { body: { ...HIKE, ...fields } });
  expect(res.status, res.text).toBe(201);
  return res.body.event as AdminEvent;
}

function rsvp(slug: string, body: Record<string, unknown>, ip?: string): Promise<Answer> {
  return call(null, "POST", `/events/rsvp/${slug}`, { body, ip });
}

const AMINA = { name: "Amina Rahman", email: "amina@example.test", response: "going", guests: 2 };

describe("administration", () => {
  it("only administrators manage events", async () => {
    const member = await makePerson(db.pool);
    expect((await call(null, "GET", "/admin/events")).status).toBe(401);
    expect((await call(member, "GET", "/admin/events")).status).toBe(403);
    expect((await call(member, "POST", "/admin/events", { body: HIKE })).status).toBe(403);
  });

  it("a chapter administrator neither manages events nor reads who answered", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin);
    await rsvp(event.rsvpSlug, AMINA);
    const chapter = await makePerson(db.pool, { admin: true, adminRegion: "greater-new-orleans" });
    for (const [method, path, body] of [
      ["GET", "/admin/events", undefined],
      ["GET", `/admin/events/${event.id}/rsvps`, undefined],
      ["GET", `/admin/events/${event.id}/rsvps.csv`, undefined],
      ["POST", "/admin/events", HIKE],
      ["DELETE", `/admin/events/${event.id}`, undefined],
    ] as const) {
      const res = await call(chapter, method, path, { body });
      expect(res.status, `${method} ${path}`).toBe(409);
      expect(res.text).not.toContain("amina@example.test");
      expect(res.body?.code ?? JSON.parse(res.text).code).toBe("out_of_region");
    }
  });

  it("creates an event with an open RSVP link and lists it", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin);
    expect(event).toMatchObject({ title: HIKE.title, date: HIKE.date, rsvpOpen: true, rsvpEnabled: true, published: true });
    expect(event.rsvpSlug).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(event.counts).toEqual({ going: 0, maybe: 0, notGoing: 0 });
    const list = await call(admin, "GET", "/admin/events");
    expect((list.body.items as AdminEvent[]).map((e) => e.id)).toEqual([event.id]);
  });

  it("refuses an event without a title, place or real date", async () => {
    const admin = await makeAdmin();
    expect((await call(admin, "POST", "/admin/events", { body: { ...HIKE, title: " " } })).status).toBe(400);
    expect((await call(admin, "POST", "/admin/events", { body: { ...HIKE, location: "" } })).status).toBe(400);
    expect((await call(admin, "POST", "/admin/events", { body: { ...HIKE, date: "2030-02-30" } })).status).toBe(400);
  });

  it("edits an event and records it in the audit log", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin);
    const res = await call(admin, "PATCH", `/admin/events/${event.id}`, { body: { ...HIKE, title: "Hike, canoeing and lunch" } });
    expect(res.status).toBe(200);
    expect(res.body.event.title).toBe("Hike, canoeing and lunch");
    const actions = await asSystem(db.pool, async (client) =>
      (await client.query("SELECT action FROM audit_log WHERE subject_id = $1 ORDER BY id", [event.id])).rows.map((r) => r.action),
    );
    expect(actions).toEqual(["event.created", "event.updated"]);
  });

  it("deletes an event and its answers", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin);
    expect((await rsvp(event.rsvpSlug, AMINA)).status).toBe(200);
    expect((await call(admin, "DELETE", `/admin/events/${event.id}`)).status).toBe(200);
    expect((await call(null, "GET", `/events/rsvp/${event.rsvpSlug}`)).status).toBe(404);
    const left = await asSystem(db.pool, async (client) => (await client.query("SELECT count(*)::int AS n FROM event_rsvps")).rows[0].n);
    expect(left).toBe(0);
  });
});

describe("the RSVP page", () => {
  it("shows the event and head counts to anyone, without names or emails", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin);
    await rsvp(event.rsvpSlug, AMINA);
    await rsvp(event.rsvpSlug, { name: "Bilal", email: "bilal@example.test", response: "maybe", guests: 1 });
    await rsvp(event.rsvpSlug, { name: "Dawud", email: "dawud@example.test", response: "not_going", guests: 0 });
    const res = await call(null, "GET", `/events/rsvp/${event.rsvpSlug}`, { origin: null });
    expect(res.status).toBe(200);
    const page = res.body.event as RsvpEvent;
    expect(page).toMatchObject({ title: HIKE.title, location: HIKE.location, rsvpOpen: true });
    // Going and maybe count each answer's guests too.
    expect(page.counts).toEqual({ going: 3, maybe: 2, notGoing: 1 });
    for (const secret of ["amina@example.test", "Amina", "bilal@example.test", "Dawud"]) expect(res.text).not.toContain(secret);
  });

  it("answers 404 for an unknown or malformed address", async () => {
    expect((await call(null, "GET", "/events/rsvp/AAAAAAAAAAAAAAAAAAAAAA")).status).toBe(404);
    expect((await call(null, "GET", "/events/rsvp/short")).status).toBe(404);
    expect((await rsvp("AAAAAAAAAAAAAAAAAAAAAA", AMINA)).status).toBe(404);
  });
});

describe("answering", () => {
  it("records an answer, and its edit token changes it later", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin);
    const first = await rsvp(event.rsvpSlug, AMINA);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ replaced: false, counts: { going: 3, maybe: 0, notGoing: 0 }, editToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    const token = first.body.editToken as string;

    const again = await rsvp(event.rsvpSlug, { ...AMINA, email: "AMINA@Example.test", response: "maybe", guests: 0, editToken: token });
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ replaced: true, counts: { going: 0, maybe: 1, notGoing: 0 }, editToken: token });

    const answers = (await call(admin, "GET", `/admin/events/${event.id}/rsvps`)).body.items as AdminRsvp[];
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ name: "Amina Rahman", email: "amina@example.test", response: "maybe", guests: 0 });
  });

  it("someone else typing the same email cannot change the answer", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin);
    const first = await rsvp(event.rsvpSlug, AMINA);
    for (const attempt of [
      { ...AMINA, name: "Someone else", response: "not_going" },
      { ...AMINA, name: "Someone else", response: "not_going", editToken: "B".repeat(43) },
    ]) {
      const res = await rsvp(event.rsvpSlug, attempt);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("already_answered");
    }
    // The stored token is only a hash: the database never holds a working one.
    const stored = await asSystem(db.pool, async (client) => (await client.query("SELECT edit_token_hash FROM event_rsvps")).rows[0].edit_token_hash);
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    expect(stored).not.toBe(first.body.editToken);
    const answers = (await call(admin, "GET", `/admin/events/${event.id}/rsvps`)).body.items as AdminRsvp[];
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ name: "Amina Rahman", response: "going", guests: 2 });
  });

  it("counts no guests for someone not going", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin);
    const res = await rsvp(event.rsvpSlug, { ...AMINA, response: "not_going", guests: 3 });
    expect(res.body.counts).toEqual({ going: 0, maybe: 0, notGoing: 1 });
    const answers = (await call(admin, "GET", `/admin/events/${event.id}/rsvps`)).body.items as AdminRsvp[];
    expect(answers[0].guests).toBe(0);
  });

  it("refuses a bad name, email, answer or guest count", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin);
    for (const bad of [
      { ...AMINA, name: "  " },
      { ...AMINA, email: "not-an-email" },
      { ...AMINA, response: "yes" },
      { ...AMINA, guests: 11 },
      { ...AMINA, guests: -1 },
      { ...AMINA, extra: true },
    ]) {
      expect((await rsvp(event.rsvpSlug, bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it("refuses a post from another site", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin);
    expect((await call(null, "POST", `/events/rsvp/${event.rsvpSlug}`, { body: AMINA, origin: "https://evil.example" })).status).toBe(403);
  });

  it("limits submissions per event per network per hour, counting refused ones too", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin);
    const other = await createEvent(admin, { title: "Another evening" });
    expect((await rsvp(event.rsvpSlug, AMINA, "198.51.100.4")).status).toBe(200);
    // Probing one email over and over counts every time, though it changes nothing.
    for (let i = 1; i < 60; i += 1) {
      const res = await rsvp(event.rsvpSlug, AMINA, "198.51.100.4");
      expect(res.status, `attempt ${i}`).toBe(409);
    }
    const blocked = await rsvp(event.rsvpSlug, { ...AMINA, email: "one-more@example.test" }, "198.51.100.4");
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe("rate_limited");
    // Another network, or the same network answering another event, is not held up.
    expect((await rsvp(event.rsvpSlug, { ...AMINA, email: "elsewhere@example.test" }, "198.51.100.5")).status).toBe(200);
    expect((await rsvp(other.rsvpSlug, { ...AMINA, email: "next@example.test" }, "198.51.100.4")).status).toBe(200);
  });
});

describe("closing and reopening", () => {
  it("never closes by itself when the event date has passed", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin, { date: "2020-01-15" });
    expect(event.rsvpOpen).toBe(true);
    expect((await rsvp(event.rsvpSlug, AMINA)).status).toBe(200);
  });

  it("turned off: the page still reads, answers are refused, and the landing page drops the link", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin);
    const off = await call(admin, "PUT", `/admin/events/${event.id}/rsvp`, { body: { enabled: false, closesAt: null } });
    expect(off.status).toBe(200);
    expect(off.body.event).toMatchObject({ rsvpEnabled: false, rsvpOpen: false });

    const page = await call(null, "GET", `/events/rsvp/${event.rsvpSlug}`);
    expect(page.status).toBe(200);
    expect(page.body.event.rsvpOpen).toBe(false);
    const refused = await rsvp(event.rsvpSlug, AMINA);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("rsvp_closed");

    const landing = (await call(null, "GET", "/events")).body.items as PublicEvent[];
    expect(landing[0]).toMatchObject({ id: event.id, rsvpOpen: false, rsvpSlug: null });

    await call(admin, "PUT", `/admin/events/${event.id}/rsvp`, { body: { enabled: true, closesAt: null } });
    expect((await rsvp(event.rsvpSlug, AMINA)).status).toBe(200);
  });

  it("closes at the time an administrator set, and not before", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin);
    const later = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const set = await call(admin, "PUT", `/admin/events/${event.id}/rsvp`, { body: { enabled: true, closesAt: later } });
    expect(set.body.event).toMatchObject({ rsvpOpen: true, rsvpClosesAt: expect.any(String) });
    expect((await rsvp(event.rsvpSlug, AMINA)).status).toBe(200);

    const earlier = new Date(Date.now() - 60 * 1000).toISOString();
    await call(admin, "PUT", `/admin/events/${event.id}/rsvp`, { body: { enabled: true, closesAt: earlier } });
    expect((await call(null, "GET", `/events/rsvp/${event.rsvpSlug}`)).body.event.rsvpOpen).toBe(false);
    expect((await rsvp(event.rsvpSlug, { ...AMINA, email: "late@example.test" })).status).toBe(409);
  });

  it("a new link retires the old address and keeps the answers", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin);
    await rsvp(event.rsvpSlug, AMINA);
    const reset = await call(admin, "POST", `/admin/events/${event.id}/link`);
    const fresh = reset.body.event as AdminEvent;
    expect(fresh.rsvpSlug).not.toBe(event.rsvpSlug);
    expect((await call(null, "GET", `/events/rsvp/${event.rsvpSlug}`)).status).toBe(404);
    expect((await call(null, "GET", `/events/rsvp/${fresh.rsvpSlug}`)).body.event.counts.going).toBe(3);
  });
});

describe("the landing page list", () => {
  it("shows published events only", async () => {
    const admin = await makeAdmin();
    const shown = await createEvent(admin);
    await createEvent(admin, { title: "Board planning", published: false });
    const items = (await call(null, "GET", "/events")).body.items as PublicEvent[];
    expect(items.map((e) => e.id)).toEqual([shown.id]);
    expect(items[0].rsvpSlug).toBe(shown.rsvpSlug);
  });
});

describe("answers and images", () => {
  it("administrators remove one answer, and read the answers as CSV", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin);
    await rsvp(event.rsvpSlug, AMINA);
    await rsvp(event.rsvpSlug, { name: "=HYPERLINK(1)", email: "b@example.test", response: "maybe", guests: 0 });
    const csv = await call(admin, "GET", `/admin/events/${event.id}/rsvps.csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(csv.text).toContain("Amina Rahman,amina@example.test,Going,2,");
    expect(csv.text).toContain("'=HYPERLINK(1),b@example.test,Maybe,0,");
    // The download is recorded; reading the list on screen is not.
    const exported = await asSystem(db.pool, async (client) =>
      (await client.query("SELECT detail FROM audit_log WHERE action = 'event.rsvps_exported' AND subject_id = $1", [event.id])).rows,
    );
    expect(exported).toEqual([{ detail: { answers: 2 } }]);

    const answers = (await call(admin, "GET", `/admin/events/${event.id}/rsvps`)).body.items as AdminRsvp[];
    const bilal = answers.find((a) => a.email === "b@example.test")!;
    expect((await call(admin, "DELETE", `/admin/events/rsvps/${bilal.id}`)).status).toBe(200);
    expect((await call(admin, "GET", `/admin/events/${event.id}/rsvps`)).body.items).toHaveLength(1);
  });

  it("serves an uploaded JPEG and refuses anything else", async () => {
    const admin = await makeAdmin();
    const event = await createEvent(admin);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const form = new FormData();
    form.set("image", new File([jpeg], "hike.jpg", { type: "image/jpeg" }));
    const up = await call(admin, "PUT", `/admin/events/${event.id}/image`, { form });
    expect(up.status, up.text).toBe(200);
    expect(up.body.event.imageVersion).toEqual(expect.any(Number));
    const img = await call(null, "GET", `/events/${event.id}/image`);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/jpeg");

    const bad = new FormData();
    bad.set("image", new File([new Uint8Array([0x3c, 0x73, 0x76, 0x67])], "x.svg", { type: "image/svg+xml" }));
    expect((await call(admin, "PUT", `/admin/events/${event.id}/image`, { form: bad })).status).toBe(415);

    expect((await call(admin, "DELETE", `/admin/events/${event.id}/image`)).body.event.imageVersion).toBeNull();
    expect((await call(null, "GET", `/events/${event.id}/image`)).status).toBe(404);
  });

  it("app_user cannot read or write the tables directly, even as an administrator", async () => {
    const admin = await makeAdmin();
    await createEvent(admin);
    await expect(asUser(db.pool, admin, (client) => client.query("SELECT * FROM event_rsvps"))).rejects.toThrow(/permission denied/);
    await expect(asUser(db.pool, admin, (client) => client.query("SELECT title FROM events"))).rejects.toThrow(/permission denied/);
    await expect(asUser(db.pool, admin, (client) => client.query("SELECT image FROM event_images"))).rejects.toThrow(/permission denied/);
    await expect(asUser(db.pool, admin, (client) => client.query("SELECT ip FROM rsvp_attempts"))).rejects.toThrow(/permission denied/);
    await expect(asUser(db.pool, null, (client) => client.query("SELECT event_rsvp_counts(gen_random_uuid())"))).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe("csv", () => {
  it("quotes commas and neutralises formulas", () => {
    const csv = rsvpsCsv([
      { id: "1", name: "Lee, Sam", email: "s@example.test", response: "going", guests: 1, createdAt: "", updatedAt: "2030-01-01" },
      { id: "2", name: "+1 guest", email: "p@example.test", response: "not_going", guests: 0, createdAt: "", updatedAt: "2030-01-01" },
    ]);
    expect(csv).toContain('"Lee, Sam",s@example.test,Going,1,2030-01-01');
    expect(csv).toContain("'+1 guest,p@example.test,Not going,0,2030-01-01");
  });
});

describe("the first social event (0027)", () => {
  it("is on the landing page as a past event with RSVPs closed and its photo", async () => {
    const sql = readFileSync(new URL("../../migrations/0027_first_social_event.sql", import.meta.url), "utf8");
    await asSystem(db.pool, (client) => client.query(sql));
    const items = (await call(null, "GET", "/events")).body.items as PublicEvent[];
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: "Hike & Canoeing",
      date: "2026-11-21",
      time: "10:00 AM",
      location: "City Park, New Orleans",
      rsvpOpen: false,
      rsvpSlug: null,
      imageVersion: expect.any(Number),
    });
    const img = await call(null, "GET", `/events/${items[0].id}/image`);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/jpeg");
    // Re-encoded without the camera's or the app's metadata (no Exif or XMP segment).
    expect(img.text).not.toContain("Exif");
    expect(img.text).not.toContain("adobe:ns:meta");
  });
});
