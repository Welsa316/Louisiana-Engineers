/**
 * Every route of the MEST Network, relative to the `/network` basename.
 *
 * Orchestrator-owned: each feature exports `RouteObject[]` from
 * `src/network/features/<area>/routes.tsx`, and the integrate step spreads it
 * into the matching list below in place of that area's stub. Layout and
 * guards stay here, so a feature never decides who may see it:
 *
 *   publicPages      anyone, public shell
 *   onboardingPages  signed in, onboarding not required, public shell
 *   memberPages      signed-in member who finished onboarding, app shell
 *   accountPages     the same, and administrators with no member profile
 *   adminPages       administrators, app shell
 */

import type { ReactNode } from "react";
import { Outlet, type RouteObject } from "react-router";
import { adminRoutes } from "../features/admin/routes";
import { authRoutes } from "../features/auth/routes";
import { discoverRoutes } from "../features/me/discover-routes";
import { useMyMentorship } from "../features/me/requests-api";
import { menteeRoutes } from "../features/me/mentee-routes";
import { meRoutes } from "../features/me/routes";
import { mentorRoutes } from "../features/mentor/routes";
import { NotificationsAppLayout, notificationRoutes } from "../features/notifications/routes";
import { onboardingRoutes } from "../features/onboarding/routes";
import { directoryRoutes } from "../features/public/directory-routes";
import { publicRoutes } from "../features/public/routes";
import { settingsRoutes } from "../features/settings/routes";
import { useSession } from "../lib/session";
import { RequireAdmin, RequireMember, RequireOnboarded, SessionPending } from "./guards";
import type { NavBadges } from "./nav";
import { NotFoundPage, PublicLayout } from "./shells";

/** Controls mounted in the app shell's header, beside the notification bell. */
const appHeaderSlot: ReactNode = null;

/** The app shell with its counts: requests waiting for the mentor's answer (unread notifications come from the bell). */
function MemberLayout() {
  const mine = useMyMentorship();
  const badges: NavBadges = mine.data?.pendingIncoming ? { mentoring: mine.data.pendingIncoming } : {};
  return <NotificationsAppLayout headerSlot={appHeaderSlot} badges={badges} />;
}

/**
 * The directory and profiles belong to both audiences. A signed-in member
 * who has finished onboarding sees them in the app shell, so following
 * "Directory" or "See your profile" never takes away their rail, tab bar
 * and Sign out; everyone else sees the public shell.
 */
function DirectoryLayout() {
  const { user, status } = useSession();
  if (status === "loading") return <SessionPending />;
  if (user && user.kind !== null && !user.hasDeletionScheduled) return <MemberLayout />;
  return <PublicLayout />;
}

/* Task 9's public and sign-in pages. */
const publicPages: RouteObject[] = [...publicRoutes, ...authRoutes];

/* Task 14's onboarding wizard. */
const onboardingPages: RouteObject[] = onboardingRoutes;

/* Home, discovery, requests and mentoring. */
const memberPages: RouteObject[] = [
  ...meRoutes,
  ...discoverRoutes,
  ...menteeRoutes,
  ...mentorRoutes,
];

/* What every account has, an administrator's included: sign-in details, email choices and notifications. */
const accountPages: RouteObject[] = [...settingsRoutes, ...notificationRoutes];

/* Task 17 (features/admin) replaces this. */
const adminPages: RouteObject[] = adminRoutes;

export const routes: RouteObject[] = [
  {
    element: <PublicLayout />,
    children: [
      ...publicPages,
      {
        element: (
          <RequireMember>
            <Outlet />
          </RequireMember>
        ),
        children: onboardingPages,
      },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
  { element: <DirectoryLayout />, children: directoryRoutes },
  {
    element: (
      <RequireMember>
        <RequireOnboarded>
          <MemberLayout />
        </RequireOnboarded>
      </RequireMember>
    ),
    children: memberPages,
  },
  {
    element: (
      <RequireMember>
        <RequireOnboarded adminOnly>
          <MemberLayout />
        </RequireOnboarded>
      </RequireMember>
    ),
    children: accountPages,
  },
  // The admin area does not wait for a profile: an administrator named in
  // ADMIN_EMAILS works here without ever joining as a member.
  {
    element: (
      <RequireMember>
        <RequireAdmin>
          <MemberLayout />
        </RequireAdmin>
      </RequireMember>
    ),
    children: adminPages,
  },
];
