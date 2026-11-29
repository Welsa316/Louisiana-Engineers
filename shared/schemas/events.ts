import { z } from "zod";
import { MAX_RSVP_GUESTS, rsvpResponses } from "../types/events";
import { dateSchema, emailSchema } from "./common";

/** `POST /api/admin/events` and `PATCH /api/admin/events/:id`. */
export const adminEventSchema = z
  .object({
    title: z.string().trim().min(1, "Give the event a title").max(120),
    date: dateSchema,
    time: z.string().trim().max(40).default(""),
    location: z.string().trim().min(1, "Say where it is").max(160),
    format: z.string().trim().max(60).default(""),
    description: z.string().trim().max(2000).default(""),
    published: z.boolean().default(true),
  })
  .strict();
export type AdminEventInput = z.infer<typeof adminEventSchema>;

/** `PUT /api/admin/events/:id/rsvp`: the link on or off, and an optional time it stops. */
export const adminEventRsvpSchema = z
  .object({
    enabled: z.boolean(),
    closesAt: z.string().datetime({ offset: true }).nullable().default(null),
  })
  .strict();
export type AdminEventRsvpInput = z.infer<typeof adminEventRsvpSchema>;

/** `POST /api/events/rsvp/:slug`. */
export const rsvpSchema = z
  .object({
    name: z.string().trim().min(1, "Add your name").max(80),
    email: emailSchema,
    response: z.enum(rsvpResponses),
    guests: z.number().int().min(0).max(MAX_RSVP_GUESTS).default(0),
    /** The token the first answer returned; needed to change that answer. */
    editToken: z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/)
      .optional(),
  })
  .strict();
export type RsvpInput = z.infer<typeof rsvpSchema>;

/** An RSVP address: 16 random bytes, base64url. */
export const rsvpSlugSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
