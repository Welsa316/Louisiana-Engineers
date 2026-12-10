/**
 * The signed-in account as the app knows it, read from `GET /api/auth/me`.
 * The answer never carries the email address (shared/types/auth.ts).
 */

import { hashKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type { MeResponse, PublicConfig, SessionUser } from "@shared/types/auth";
import { api } from "./api";
import { clearJoinIntent } from "../features/auth/join-intent";
import { clearOnboardingDrafts } from "./onboarding-draft";
import { queryKeys } from "./query";

export type SessionStatus = "loading" | "anon" | "ready";

export interface Session {
  user: SessionUser | null;
  status: SessionStatus;
  /** Re-reads the session, for example after onboarding changes `kind`. */
  refresh: () => Promise<SessionUser | null>;
}

const fetchSession = () => api<MeResponse>("/auth/me");

export function useSession(): Session {
  const query = useQuery({
    queryKey: queryKeys.session,
    queryFn: fetchSession,
    staleTime: 60_000,
  });
  const { refetch } = query;

  const refresh = useCallback(async () => {
    const result = await refetch();
    return result.data?.user ?? null;
  }, [refetch]);

  const user = query.data?.user ?? null;
  // A failed session read (server down) is treated as signed out rather than
  // leaving every guarded page on a spinner.
  const status: SessionStatus = query.isPending ? "loading" : user ? "ready" : "anon";
  return { user, status, refresh };
}

let signedOutAt = 0;

/**
 * Whether this tab signed out a moment ago. The router applies navigations
 * in a transition, so the session turning to signed out can render the old
 * members-only page once more before the navigation home lands; its guard
 * then sends the person home with the signed-out notice, not to sign in.
 */
export function justSignedOut(): boolean {
  return Date.now() - signedOutAt < 5_000;
}

/**
 * Signs out on the server, then forgets every cached answer so nothing the
 * previous account could read stays in memory. `beforeForget` runs between
 * the two: the caller navigates there, so the page it lands on is already
 * showing when the session turns to signed out. Forgetting first would let
 * the guard of a members-only page redirect to sign in before the
 * navigation happened, and the person would land on "Welcome back".
 */
export function useSignOut(): (beforeForget?: () => void | Promise<void>) => Promise<void> {
  const client = useQueryClient();
  return useCallback(
    async (beforeForget) => {
      // Only forget the session locally once the server has ended it; if the
      // request fails the cookie is still valid, so the caller shows an error.
      await api("/auth/signout", { method: "POST" });
      // Unfinished onboarding stays on this device only while its owner is
      // signed in, and the next person on a shared device starts Join afresh.
      clearOnboardingDrafts();
      clearJoinIntent();
      await beforeForget?.();
      // Drop every other answer, but keep the session query itself and set it
      // to signed out: `clear()` would detach the mounted `useSession` callers
      // from the cache, so a page that stays put kept showing the old account.
      signedOutAt = Date.now();
      const sessionHash = hashKey(queryKeys.session);
      client.removeQueries({ predicate: (query) => query.queryHash !== sessionHash });
      client.setQueryData<MeResponse>(queryKeys.session, { user: null });
    },
    [client],
  );
}

/** `GET /api/config/public`: whether Google sign-in is offered and whether the platform is paused. */
export function usePublicConfig() {
  return useQuery({
    queryKey: queryKeys.publicConfig,
    queryFn: () => api<PublicConfig>("/config/public"),
    staleTime: 5 * 60_000,
  });
}
