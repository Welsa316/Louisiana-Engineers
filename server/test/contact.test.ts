import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withSystem } from "../src/db/tx";
import { sendOutboxRow } from "../src/email/outbox";
import type { Mailer, OutgoingEmail } from "../src/email/resend";
import "../src/email/templates/all";
import { createContactRoutes } from "../src/routes/contact";
import { ORIGIN } from "./auth/flows";
import { asUser, createTestDb, testApp, truncateAll, type TestDb } from "./harness";

/**
 * The site's contact form: anyone can send a message, it reaches the
 * organizers' address with the sender as Reply-To, the message does not
 * stay in the database once sent, and one address cannot flood the inbox.
 */

let db: TestDb;
const app = testApp(new Hono().route("/contact", createContactRoutes({ trustProxy: true, trustProxyHops: 1, appOrigin: ORIGIN, nodeEnv: "test" })));

const MESSAGE = {
  name: "Sara Ahmed",
  email: "sara@example.test",
  subject: "Events",
  message: "Is the spring speaker evening open to students from Baton Rouge?",
};

function send(body: Record<string, unknown>, ip = "198.51.100.10", origin: string | null = ORIGIN) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": ip };
  if (origin) headers.origin = origin;
  return app.request("/api/contact", { method: "POST", headers, body: JSON.stringify(body) });
}

const outbox = () =>
  db.pool.query<{ id: string; to_email: string; template: string; payload: Record<string, string>; sent_at: Date | null }>(
    "SELECT id, to_email::text AS to_email, template, payload, sent_at FROM email_outbox WHERE template = 'contact-message' ORDER BY created_at",
  );

beforeAll(async () => {
  db = await createTestDb();
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await truncateAll(db.pool);
  await db.pool.query("DELETE FROM contact_messages");
});

describe("contact form", () => {
  it("queues_one_email_to_the_organizers_with_the_sender_as_reply_to", async () => {
    const res = await send(MESSAGE);
    expect(res.status).toBe(202);
    const rows = (await outbox()).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].to_email).toBe("admin@mestnola.com");
    expect(rows[0].payload).toEqual({
      name: "Sara Ahmed",
      reply_to: "sara@example.test",
      subject: "Events",
      message: MESSAGE.message,
    });

    const sent: OutgoingEmail[] = [];
    const mailer: Mailer = { kind: "log", send: async (m) => void sent.push(m) };
    await withSystem((tx) => sendOutboxRow(tx, rows[0].id, mailer));
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("admin@mestnola.com");
    expect(sent[0].replyTo).toBe("sara@example.test");
    expect(sent[0].subject).toBe("Contact form: Events");
    expect(sent[0].text).toContain(MESSAGE.message);
    expect(sent[0].html).toContain("Sara Ahmed");

    // Once sent, the message lives in the inbox only.
    const after = (await outbox()).rows[0];
    expect(after.sent_at).not.toBeNull();
    expect(after.payload).toEqual({});
  });

  it("drops_a_message_whose_hidden_field_is_filled_in_without_saying_so", async () => {
    const res = await send({ ...MESSAGE, website: "https://spam.example" });
    expect(res.status).toBe(202);
    expect((await outbox()).rows).toHaveLength(0);
  });

  it("refuses_a_short_message_a_bad_address_and_a_foreign_origin", async () => {
    expect((await send({ ...MESSAGE, message: "hi" })).status).toBe(400);
    expect((await send({ ...MESSAGE, email: "not-an-address" })).status).toBe(400);
    expect((await send(MESSAGE, "198.51.100.10", "https://elsewhere.example")).status).toBe(403);
    expect((await outbox()).rows).toHaveLength(0);
  });

  it("allows_three_messages_an_hour_from_one_address", async () => {
    for (let i = 0; i < 3; i += 1) expect((await send(MESSAGE, "198.51.100.20")).status).toBe(202);
    const fourth = await send(MESSAGE, "198.51.100.20");
    expect(fourth.status).toBe(429);
    expect(await fourth.json()).toEqual({ code: "rate_limited" });
    // Another address is not held up by the first.
    expect((await send(MESSAGE, "198.51.100.21")).status).toBe(202);
    expect((await outbox()).rows).toHaveLength(4);
  });

  it("counts_one_ipv6_network_as_one_sender", async () => {
    for (let i = 1; i <= 3; i += 1) expect((await send(MESSAGE, `2001:db8:1:2::${i}`)).status).toBe(202);
    expect((await send(MESSAGE, "2001:db8:1:2::99")).status).toBe(429);
  });

  it("keeps_requests_away_from_the_rate_table", async () => {
    await send(MESSAGE);
    await expect(asUser(db.pool, null, (c) => c.query("SELECT * FROM contact_messages"))).rejects.toThrow(/permission denied/);
    await expect(asUser(db.pool, null, (c) => c.query("INSERT INTO contact_messages (ip_bucket) VALUES (NULL)"))).rejects.toThrow(/permission denied/);
  });
});
