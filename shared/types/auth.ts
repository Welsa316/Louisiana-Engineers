/**
 * Response shapes of the sign-in and public configuration endpoints
 * (`/api/auth/*`, `/api/config/public`).
 */

import type { ApprovalState, MentorStatus, ProfileKind } from "./common";

/** The signed-in account as the app sees it. Never carries the email address. */
export interface SessionUser {
  id: string;
  /** The profile's first name, for "signed in as"; null until onboarding sets one. */
  firstName: string | null;
  /** null until onboarding is completed */
  kind: ProfileKind | null;
  approvalState: ApprovalState;
  isAdmin: boolean;
  /** null until the mentorship settings table exists (Task 11) */
  mentorStatus: MentorStatus | null;
  hasDeletionScheduled: boolean;
}

/** `GET /api/auth/me` */
export interface MeResponse {
  user: SessionUser | null;
}

/** `GET /api/config/public` */
export interface PublicConfig {
  googleEnabled: boolean;
  platformPaused: boolean;
  /** `config.default_max_active`: what onboarding prefills as "mentees at once". */
  defaultMaxActive: number;
}

/** `POST /api/auth/dev-login` (test mode only) */
export interface DevLoginResponse {
  userId: string;
  redirect: SignInRedirect;
}

/** `GET /api/auth/dev-last-link?email=` (test mode only): the last set-password link sent there. */
export interface DevLastLinkResponse {
  link: string;
}

/** `POST /api/auth/password` and `POST /api/auth/login`: where the new session lands. */
export interface SignedInResponse {
  redirect: SignInRedirect;
}

/** Where a successful sign-in lands. */
export type SignInRedirect = "/network/onboarding" | "/network/scheduled-for-deletion" | "/network/me" | "/network/admin";

/**
 * Where an old emailed sign-in link lands (magic links were retired when
 * passwords arrived, 0024), and where a broken Google sign-in sends people.
 */
export const SIGN_IN_FAILED_PATH = "/network/signin?error=link";

/** Where a failed or canceled Google sign-in lands. */
export const GOOGLE_SIGN_IN_FAILED_PATH = "/network/signin?error=google";

/** `POST /api/auth/email-change/confirm`: whether this browser is still signed in to the account. */
export interface EmailChangeConfirmed {
  signedIn: boolean;
}

/** `GET /api/auth/account`: the signed-in account's own address, and whether it has a password. */
export interface AccountSignIn {
  email: string | null;
  hasPassword: boolean;
}
