import { randomBytes } from "node:crypto";
import type { AdminEventInput, AdminEventRsvpInput, RsvpInput } from "@shared/schemas/events";
import type { AdminEvent, AdminRsvp, PublicEvent, RsvpEvent, RsvpSubmitted } from "@shared/types/events";
import type { Db } from "../db/tx";

/**
 * Events and their public RSVP links (migration 0025). Every read and write
 * is one SQL function: the public ones answer to anyone (the landing page,
 * the RSVP page, an answer), the admin_* ones check is_admin() and audit.
 * This module only shapes arguments and results.
 */

/** A new RSVP address: 16 random bytes, base64url (22 characters). */
export function newRsvpSlug(): string {
  return randomBytes(16).toString("base64url");
}

export async function publicEvents(db: Db): Promise<PublicEvent[]> {
  const { events } = await db.one<{ events: PublicEvent[] }>("SELECT public_events() AS events");
  return events;
}

export async function rsvpEvent(db: Db, slug: string): Promise<RsvpEvent | null> {
  const { event } = await db.one<{ event: RsvpEvent | null }>("SELECT rsvp_event($1) AS event", [slug]);
  return event;
}

export async function submitRsvp(db: Db, slug: string, input: RsvpInput, ip: string | null): Promise<RsvpSubmitted> {
  const { result } = await db.one<{ result: RsvpSubmitted }>(
    "SELECT submit_rsvp($1, $2, $3, $4::rsvp_response, $5, $6::inet) AS result",
    [slug, input.name, input.email, input.response, input.guests, ip],
  );
  return result;
}

export interface EventImage {
  image: Buffer;
  contentType: string;
  version: string;
}

export async function eventImage(db: Db, eventId: string): Promise<EventImage | null> {
  const row = await db.maybeOne<{ image: Buffer; content_type: string; updated_at: Date }>(
    "SELECT image, content_type, updated_at FROM event_image($1)",
    [eventId],
  );
  return row ? { image: row.image, contentType: row.content_type, version: String(row.updated_at.getTime()) } : null;
}

/* ----------------------------------------------------------------- admin */

export async function adminEvents(db: Db): Promise<AdminEvent[]> {
  const { events } = await db.one<{ events: AdminEvent[] }>("SELECT admin_events() AS events");
  return events;
}

export async function adminEvent(db: Db, id: string): Promise<AdminEvent | null> {
  return (await adminEvents(db)).find((e) => e.id === id) ?? null;
}

export async function adminEventRsvps(db: Db, eventId: string): Promise<AdminRsvp[]> {
  const { rsvps } = await db.one<{ rsvps: AdminRsvp[] }>("SELECT admin_event_rsvps($1) AS rsvps", [eventId]);
  return rsvps;
}

export async function createEvent(db: Db, input: AdminEventInput): Promise<string> {
  const { id } = await db.one<{ id: string }>("SELECT admin_save_event(NULL, $1::jsonb, $2) AS id", [
    JSON.stringify(input),
    newRsvpSlug(),
  ]);
  return id;
}

export async function updateEvent(db: Db, id: string, input: AdminEventInput): Promise<void> {
  await db.query("SELECT admin_save_event($1, $2::jsonb)", [id, JSON.stringify(input)]);
}

export async function setEventRsvp(db: Db, id: string, input: AdminEventRsvpInput): Promise<void> {
  await db.query("SELECT admin_set_event_rsvp($1, $2, $3::timestamptz)", [id, input.enabled, input.closesAt]);
}

export async function resetEventLink(db: Db, id: string): Promise<void> {
  await db.query("SELECT admin_reset_event_link($1, $2)", [id, newRsvpSlug()]);
}

export async function setEventImage(db: Db, id: string, bytes: Uint8Array | null, contentType: string | null): Promise<void> {
  await db.query("SELECT admin_set_event_image($1, $2, $3)", [id, bytes ? Buffer.from(bytes) : null, contentType]);
}

export async function deleteEvent(db: Db, id: string): Promise<void> {
  await db.query("SELECT admin_delete_event($1)", [id]);
}

export async function deleteRsvp(db: Db, rsvpId: string): Promise<void> {
  await db.query("SELECT admin_delete_rsvp($1)", [rsvpId]);
}

/** The answers as CSV for a spreadsheet; cells that start like a formula are quoted with a leading apostrophe. */
export function rsvpsCsv(rsvps: AdminRsvp[]): string {
  const cell = (value: string | number) => {
    let text = String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const label = { going: "Going", maybe: "Maybe", not_going: "Not going" } as const;
  const lines = [["Name", "Email", "Answer", "Guests", "Answered"].join(",")];
  for (const r of rsvps) {
    lines.push([r.name, r.email, label[r.response], r.guests, r.updatedAt].map(cell).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}
