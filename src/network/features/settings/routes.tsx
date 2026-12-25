/**
 * The settings area, relative to `/network` (03 section 2.1). The
 * orchestrator spreads `settingsRoutes` into `accountPages` in
 * src/network/app/routes.tsx, behind `RequireMember` and `RequireOnboarded`,
 * which also lets in administrators with no member profile; the layout keeps
 * those to Account and Notifications. `account` holds the data export and
 * account deletion (Task 26).
 */

import type { RouteObject } from "react-router";
import { NotFoundPage } from "../../app/shells";
import { isAdminOnly } from "../../lib/admin-only";
import { useSession } from "../../lib/session";
import { AccountSettings } from "./Account";
import { CalendarSettings } from "./CalendarSettings";
import { SettingsLayout } from "./Layout";
import { MentorshipSettings } from "./MentorshipSettings";
import { NotificationSettings } from "./NotificationSettings";
import { Preview } from "./Preview";
import { PrivacySettings } from "./PrivacySettings";
import { ProfileSettings } from "./ProfileSettings";

/** `/settings` on a wide screen: the profile, or the account for an administrator who has no profile. */
function SettingsIndex() {
  const { user } = useSession();
  return user && isAdminOnly(user) ? <AccountSettings /> : <ProfileSettings metaTitle="Profile and settings" />;
}

export const settingsRoutes: RouteObject[] = [
  {
    path: "settings",
    element: <SettingsLayout />,
    children: [
      // A phone shows the list of sections here; a wider screen, the first of them.
      { index: true, element: <SettingsIndex /> },
      { path: "profile", element: <ProfileSettings /> },
      { path: "privacy", element: <PrivacySettings /> },
      { path: "mentorship", element: <MentorshipSettings /> },
      { path: "notifications", element: <NotificationSettings /> },
      { path: "calendar", element: <CalendarSettings /> },
      { path: "preview", element: <Preview /> },
      { path: "account", element: <AccountSettings /> },
      { path: "*", element: <NotFoundPage inApp /> },
    ],
  },
];
