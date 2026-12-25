import type { SessionUser } from "@shared/types/auth";

/**
 * An administrator with no member profile. This is a finished account of its
 * own kind, not a member who stopped part way through joining: it never sees
 * onboarding, mentorship or a prompt to join, and its home is the admin area.
 *
 * A member who was later made an administrator has a `kind` and keeps the
 * member app, with Administration added to it.
 */
export function isAdminOnly(user: Pick<SessionUser, "kind" | "isAdmin">): boolean {
  return user.isAdmin && user.kind === null;
}
