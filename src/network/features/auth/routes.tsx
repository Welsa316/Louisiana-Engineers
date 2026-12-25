/**
 * Sign-in routes, relative to `/network`. The orchestrator spreads these into
 * `publicPages` in src/network/app/routes.tsx: sign in, join, forgot
 * password, check your email, the set-password gate the emailed link opens,
 * and the deletion grace screen.
 */

import type { RouteObject } from "react-router";
import { CheckEmail } from "./CheckEmail";
import { ConfirmEmail } from "./ConfirmEmail";
import { ForgotPassword } from "./ForgotPassword";
import { Join } from "./Join";
import { ScheduledForDeletion } from "./ScheduledForDeletion";
import { SetPassword } from "./SetPassword";
import { SignIn } from "./SignIn";

export const authRoutes: RouteObject[] = [
  { path: "signin", element: <SignIn /> },
  { path: "check-email", element: <CheckEmail /> },
  { path: "join", element: <Join /> },
  { path: "forgot-password", element: <ForgotPassword /> },
  { path: "set-password", element: <SetPassword /> },
  { path: "confirm-email", element: <ConfirmEmail /> },
  { path: "scheduled-for-deletion", element: <ScheduledForDeletion /> },
];
