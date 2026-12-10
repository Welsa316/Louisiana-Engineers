/**
 * Events and their public RSVP links (migration 0025). The landing page
 * reads `PublicEvent`s, the RSVP page one `RsvpEvent`, and Administration,
 * Events reads `AdminEvent`s and each event's `AdminRsvp`s.
 */

export const rsvpResponses = ["going", "maybe", "not_going"] as const;
export type RsvpResponse = (typeof rsvpResponses)[number];

/** Most guests one answer may bring. */
export const MAX_RSVP_GUESTS = 10;

/** Head counts: going and maybe include each answer's guests. */
export interface RsvpCounts {
  going: number;
  maybe: number;
  notGoing: number;
}

export interface EventFields {
  id: string;
  title: string;
  /** YYYY-MM-DD. */
  date: string;
  /** Display time, for example "10:00 AM"; empty for none. */
  time: string;
  location: string;
  /** Hike, Speaker talk; empty for none. */
  format: string;
  description: string;
  /** Whether the RSVP link takes answers now. */
  rsvpOpen: boolean;
  /** When the link stops taking answers, if an administrator set a time. */
  rsvpClosesAt: string | null;
  /** Changes when the image does (a cache key); null when there is no image. */
  imageVersion: number | null;
}

/** The landing page: `rsvpSlug` only while RSVPs are open. */
export interface PublicEvent extends EventFields {
  rsvpSlug: string | null;
}

/** `GET /api/events/rsvp/:slug`. */
export interface RsvpEvent extends EventFields {
  counts: RsvpCounts;
}

/** `POST /api/events/rsvp/:slug`. */
export interface RsvpSubmitted {
  /** This changed the answer the token belongs to. */
  replaced: boolean;
  counts: RsvpCounts;
  /** Keep it in the browser: changing this answer later needs it. */
  editToken: string;
}

export interface AdminEvent extends EventFields {
  published: boolean;
  /** The switch; `rsvpOpen` also accounts for `rsvpClosesAt`. */
  rsvpEnabled: boolean;
  rsvpSlug: string;
  counts: RsvpCounts;
  createdAt: string;
  updatedAt: string;
}

export interface AdminRsvp {
  id: string;
  name: string;
  email: string;
  response: RsvpResponse;
  guests: number;
  createdAt: string;
  updatedAt: string;
}

/** Image limits for an event: resized in the browser before upload. */
export const eventImageLimits = { maxEdge: 1600, maxBytes: 600_000 } as const;
