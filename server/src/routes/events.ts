import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { uuidSchema } from "@shared/schemas/common";
import { adminEventRsvpSchema, adminEventSchema, rsvpSchema, rsvpSlugSchema } from "@shared/schemas/events";
import { eventImageLimits, type AdminEvent, type AdminRsvp, type PublicEvent, type RsvpEvent, type RsvpSubmitted } from "@shared/types/events";
import { allowedOrigins, originCheck, requireAdmin, userIdOf } from "../auth/middleware";
import { withUser } from "../db/tx";
import { env } from "../env";
import { AppError, domainErrorCode } from "../http/errors";
import { validate } from "../http/validate";
import * as events from "../services/events";
import { sniffImageType } from "../services/photos";
import { clientIp } from "./auth";

/**
 * Events (migration 0025), as two sub-apps for the aggregator:
 *
 * - `eventRoutes`, mounted at `/events`, open to anyone with no session:
 *   `GET /api/events` (the landing page's list), `GET /api/events/:id/image`,
 *   and the RSVP page's `GET` and `POST /api/events/rsvp/:slug`. An unknown
 *   address answers 404; a closed one still reads, and refuses an answer
 *   with 409 `rsvp_closed`. An email that already answered changes its
 *   answer only with the edit token its first answer returned (409
 *   `already_answered` otherwise). Too many submissions to one event from one
 *   network in an hour answer 429 `rate_limited`.
 * - `adminEventRoutes`, mounted at `/admin`: creating, editing and deleting
 *   events, the RSVP switch and close time, a new link, the image, and the
 *   answers (as JSON or CSV), all behind `requireAdmin`.
 */

const idParam = z.object({ id: uuidSchema });
const slugParam = z.object({ slug: rsvpSlugSchema });
const rsvpIdParam = z.object({ rsvpId: uuidSchema });

/** Room for the image plus the multipart framing; anything bigger is refused unread. */
const MAX_UPLOAD_BODY = eventImageLimits.maxBytes + 64 * 1024;
const tooLarge = () => new AppError(413, "too_large", "image over the size limit");
const notFound = () => new AppError(404, "not_found", "no event at this address");

export interface EventRouteOptions {
  trustProxy?: boolean;
  trustProxyHops?: number;
}

export function createEventRoutes(options: EventRouteOptions = {}): Hono {
  const trustProxy = options.trustProxy ?? env.TRUST_PROXY;
  const trustProxyHops = options.trustProxyHops ?? env.TRUST_PROXY_HOPS;
  const app = new Hono();

  app.get("/", async (c) => {
    const list = await withUser(null, (db) => events.publicEvents(db));
    c.header("Cache-Control", "no-cache");
    return c.json<{ items: PublicEvent[] }>({ items: list });
  });

  app.get("/rsvp/:slug", async (c) => {
    const parsed = slugParam.safeParse(c.req.param());
    if (!parsed.success) throw notFound();
    const event = await withUser(null, (db) => events.rsvpEvent(db, parsed.data.slug));
    if (!event) throw notFound();
    c.header("Cache-Control", "no-store");
    c.header("X-Robots-Tag", "noindex");
    return c.json<{ event: RsvpEvent }>({ event });
  });

  app.post("/rsvp/:slug", originCheck(allowedOrigins()), validate(rsvpSchema), async (c) => {
    const parsed = slugParam.safeParse(c.req.param());
    if (!parsed.success) throw notFound();
    const ip = clientIp(c, trustProxy, trustProxyHops);
    try {
      const result = await withUser(null, (db) => events.submitRsvp(db, parsed.data.slug, c.req.valid("json"), ip));
      c.header("Cache-Control", "no-store");
      if ("error" in result) throw new AppError(409, "already_answered", "this email has already answered");
      return c.json<RsvpSubmitted>(result);
    } catch (error) {
      const code = domainErrorCode(error);
      if (code === "not_found") throw notFound();
      if (code === "rate_limited") throw new AppError(429, "rate_limited", "too many answers from this network");
      throw error;
    }
  });

  app.get("/:id/image", validate(idParam, "param"), async (c) => {
    const image = await withUser(null, (db) => events.eventImage(db, c.req.valid("param").id));
    if (!image) throw new AppError(404, "not_found", "no image");
    sendImage(c, image);
    if (c.req.header("if-none-match") === `"${image.version}"`) return c.body(null, 304);
    return c.body(new Uint8Array(image.image));
  });

  return app;
}

function sendImage(c: Context, image: events.EventImage): void {
  c.header("Content-Type", image.contentType);
  // The URL carries the version, so a cached copy is never stale.
  c.header("Cache-Control", "public, max-age=31536000, immutable");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Content-Security-Policy", "default-src 'none'");
  c.header("ETag", `"${image.version}"`);
}

export function createAdminEventRoutes(): Hono {
  const app = new Hono();
  // Before the admin check: the limit can swap in a guarded copy of the
  // request, and the session the check resolves is remembered per request.
  app.use("/events/:id/image", bodyLimit({ maxSize: MAX_UPLOAD_BODY, onError: () => { throw tooLarge(); } }));
  app.use("/events", requireAdmin);
  app.use("/events/*", requireAdmin);
  app.use("/events", noStore);
  app.use("/events/*", noStore);

  app.get("/events", async (c) => {
    const list = await withUser(userIdOf(c), (db) => events.adminEvents(db));
    return c.json<{ items: AdminEvent[] }>({ items: list });
  });

  app.post("/events", validate(adminEventSchema), async (c) => {
    const event = await withUser(userIdOf(c), async (db) => {
      const id = await events.createEvent(db, c.req.valid("json"));
      return events.adminEvent(db, id);
    });
    return c.json<{ event: AdminEvent | null }>({ event }, 201);
  });

  app.patch("/events/:id", validate(idParam, "param"), validate(adminEventSchema), async (c) => {
    const { id } = c.req.valid("param");
    const event = await withUser(userIdOf(c), async (db) => {
      await events.updateEvent(db, id, c.req.valid("json"));
      return events.adminEvent(db, id);
    });
    return c.json<{ event: AdminEvent | null }>({ event });
  });

  app.delete("/events/:id", validate(idParam, "param"), async (c) => {
    await withUser(userIdOf(c), (db) => events.deleteEvent(db, c.req.valid("param").id));
    return c.json({ ok: true });
  });

  app.put("/events/:id/rsvp", validate(idParam, "param"), validate(adminEventRsvpSchema), async (c) => {
    const { id } = c.req.valid("param");
    const event = await withUser(userIdOf(c), async (db) => {
      await events.setEventRsvp(db, id, c.req.valid("json"));
      return events.adminEvent(db, id);
    });
    return c.json<{ event: AdminEvent | null }>({ event });
  });

  app.post("/events/:id/link", validate(idParam, "param"), async (c) => {
    const { id } = c.req.valid("param");
    const event = await withUser(userIdOf(c), async (db) => {
      await events.resetEventLink(db, id);
      return events.adminEvent(db, id);
    });
    return c.json<{ event: AdminEvent | null }>({ event });
  });

  app.put(
    "/events/:id/image",
    validate(idParam, "param"),
    async (c) => {
      const form = await c.req.parseBody();
      const file = form.image;
      if (!(file instanceof File)) {
        throw new AppError(400, "validation", "no image file", { issues: [{ path: ["image"], message: "Choose an image" }] });
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.byteLength > eventImageLimits.maxBytes) throw tooLarge();
      const contentType = sniffImageType(bytes);
      if (!contentType) throw new AppError(415, "unsupported_media_type", "image is not a JPEG or WebP");
      const { id } = c.req.valid("param");
      const event = await withUser(userIdOf(c), async (db) => {
        await events.setEventImage(db, id, bytes, contentType);
        return events.adminEvent(db, id);
      });
      return c.json<{ event: AdminEvent | null }>({ event });
    },
  );

  app.delete("/events/:id/image", validate(idParam, "param"), async (c) => {
    const { id } = c.req.valid("param");
    const event = await withUser(userIdOf(c), async (db) => {
      await events.setEventImage(db, id, null, null);
      return events.adminEvent(db, id);
    });
    return c.json<{ event: AdminEvent | null }>({ event });
  });

  app.get("/events/:id/rsvps", validate(idParam, "param"), async (c) => {
    const rsvps = await withUser(userIdOf(c), (db) => events.adminEventRsvps(db, c.req.valid("param").id));
    return c.json<{ items: AdminRsvp[] }>({ items: rsvps });
  });

  app.get("/events/:id/rsvps.csv", async (c) => {
    const parsed = idParam.safeParse(c.req.param());
    if (!parsed.success) throw notFound();
    const rsvps = await withUser(userIdOf(c), (db) => events.adminEventRsvps(db, parsed.data.id, true));
    c.header("Content-Type", "text/csv; charset=utf-8");
    c.header("Content-Disposition", 'attachment; filename="rsvps.csv"');
    return c.body(events.rsvpsCsv(rsvps));
  });

  app.delete("/events/rsvps/:rsvpId", validate(rsvpIdParam, "param"), async (c) => {
    await withUser(userIdOf(c), (db) => events.deleteRsvp(db, c.req.valid("param").rsvpId));
    return c.json({ ok: true });
  });

  return app;
}

async function noStore(c: Context, next: () => Promise<void>): Promise<void> {
  await next();
  c.header("Cache-Control", "no-store");
}

export const eventRoutes = createEventRoutes();
export const adminEventRoutes = createAdminEventRoutes();
