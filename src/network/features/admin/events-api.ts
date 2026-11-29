/**
 * Queries and actions for Administration, Events, over `/api/admin/events`.
 * Every change refreshes the event list and the one event's answers.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AdminEventInput, AdminEventRsvpInput } from "@shared/schemas/events";
import type { AdminEvent, AdminRsvp } from "@shared/types/events";
import { api, isApiError } from "../../lib/api";

export const eventKeys = {
  all: ["admin", "events"] as const,
  rsvps: (id: string) => ["admin", "events", id, "rsvps"] as const,
};

export function useAdminEvents() {
  return useQuery({
    queryKey: eventKeys.all,
    queryFn: async () => (await api<{ items: AdminEvent[] }>("/admin/events")).items,
  });
}

export function useEventRsvps(id: string | undefined) {
  return useQuery({
    queryKey: eventKeys.rsvps(id ?? ""),
    enabled: Boolean(id),
    queryFn: async () => (await api<{ items: AdminRsvp[] }>(`/admin/events/${id}/rsvps`)).items,
  });
}

type EventAnswer = { event: AdminEvent | null };

export function useEventAction<TVars>(request: (vars: TVars) => { path: string; method: "POST" | "PATCH" | "PUT" | "DELETE"; body?: unknown }) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: TVars) => {
      const { path, method, body } = request(vars);
      return api<EventAnswer>(path, { method, body: body as FormData | Record<string, unknown> | undefined });
    },
    onSuccess: () => client.invalidateQueries({ queryKey: eventKeys.all }),
  });
}

export const createEventRequest = (input: AdminEventInput) => ({ path: "/admin/events", method: "POST" as const, body: input });
export const updateEventRequest = ({ id, input }: { id: string; input: AdminEventInput }) => ({
  path: `/admin/events/${id}`,
  method: "PATCH" as const,
  body: input,
});
export const rsvpSwitchRequest = ({ id, input }: { id: string; input: AdminEventRsvpInput }) => ({
  path: `/admin/events/${id}/rsvp`,
  method: "PUT" as const,
  body: input,
});

/** The public RSVP address for a slug, on this site. */
export function rsvpUrl(slug: string): string {
  return new URL(`/rsvp/${slug}`, window.location.origin).toString();
}

/** Plain-language text for a refused event action. */
export function eventErrorText(error: unknown): string {
  if (isApiError(error, "validation")) {
    return error.issues[0]?.message ?? "Check the details and try again.";
  }
  if (isApiError(error, "invalid_event")) return "Check the title, date and place, then try again.";
  if (isApiError(error, "too_large")) return "That image is too large even after shrinking it. Try a smaller one.";
  if (isApiError(error, "unsupported_media_type")) return "Use a JPEG, PNG or WebP image.";
  if (isApiError(error, "not_found")) return "That event no longer exists. It may have been deleted.";
  if (isApiError(error, "out_of_region")) {
    return "Events apply to the whole network, so only an administrator for every region can manage them.";
  }
  if (isApiError(error, "not_admin")) return "Your administrator role has been removed.";
  if (isApiError(error, "network")) return "The server could not be reached. Check your connection and try again.";
  return "Something went wrong. Try again in a moment.";
}

export const RESPONSE_LABEL = { going: "Going", maybe: "Maybe", not_going: "Not going" } as const;
