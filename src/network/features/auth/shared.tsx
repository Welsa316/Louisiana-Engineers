/**
 * Pieces the sign-in screens share: the explanatory side panel, the Google
 * button (shown only when the server enables Google), and the panel a
 * signed-in person sees instead of a sign-in form.
 */

import { useState, type MouseEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { ArrowUpRight, LogOut, ShieldCheck } from "lucide-react";
import type { SessionUser } from "@shared/types/auth";
import { isAdminOnly } from "../../lib/admin-only";
import { usePublicConfig, useSignOut } from "../../lib/session";
import { Notice, Star } from "../../ui/ui";

/** Where "my account" leads for a signed-in person. */
export function accountPath(user: SessionUser): string {
  if (user.hasDeletionScheduled) return "/scheduled-for-deletion";
  if (isAdminOnly(user)) return "/admin";
  return user.kind === null ? "/onboarding" : "/me";
}

/** What the header and menu call the link to `accountPath`. */
export function accountLabel(user: SessionUser): string {
  if (isAdminOnly(user)) return "Administration";
  return user.kind === null ? "Finish signing up" : "My dashboard";
}

/** The panel beside the sign-in and check-email forms. */
export function AuthSide({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <aside className="pn-auth-side">
      <Star className="pn-hero-star" />
      <span className="pn-kicker">MEST Network</span>
      <h2 className="mt-6">{title}</h2>
      {children}
    </aside>
  );
}

/** The two promises the sign-in screens make, as a short list. */
export function AuthPromises() {
  return (
    <ul className="mt-10 grid gap-4 t-small text-fg-2 max-w-[40ch]">
      <li className="flex gap-3">
        <ShieldCheck size={16} aria-hidden="true" className="text-accent mt-0.5 shrink-0" />
        Your sign-in address is never shown on your profile.
      </li>
      <li className="flex gap-3">
        <ShieldCheck size={16} aria-hidden="true" className="text-accent mt-0.5 shrink-0" />
        You can delete your account yourself, at any time.
      </li>
    </ul>
  );
}

/**
 * "Continue with Google", rendered only when `GET /api/config/public` says
 * Google is configured. It is a full page navigation to the server, not a
 * client route. `beforeLeave` can stop it (Join checks its fields first).
 */
export function GoogleSignIn({ beforeLeave }: { beforeLeave?: () => boolean }) {
  const config = usePublicConfig();
  if (!config.data?.googleEnabled) return null;
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (beforeLeave && !beforeLeave()) event.preventDefault();
  };
  return (
    <>
      <div className="pn-oauth">
        <a href="/api/auth/google" className="btn btn-outline btn-block" onClick={onClick}>
          Continue with Google
        </a>
      </div>
      <div className="pn-or">or</div>
    </>
  );
}

/** Router state the network home reads to say "You are signed out." */
export interface SignedOutState {
  signedOut: true;
}

export function isSignedOutState(state: unknown): state is SignedOutState {
  return typeof state === "object" && state !== null && (state as { signedOut?: unknown }).signedOut === true;
}

/**
 * The one Sign out control, used in the app rail, the phone menus, the
 * public header and the signed-in panels. It ends the session, goes to the
 * network home (which says "You are signed out"), then forgets the cached
 * session. A failed request leaves the person signed in and says so.
 *
 * The label sits in a span so the narrow rail can hide it; `aria-label`
 * and `title` keep the icon-only button named and explained.
 */
export function SignOutAction({
  className = "btn btn-ghost",
  onDone,
  stay = false,
}: {
  className?: string;
  onDone?: () => void;
  /** Stay on this (public) page, as the Sign in and Join panels do: the next step is signing in as someone else. */
  stay?: boolean;
}) {
  const signOut = useSignOut();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={busy}
        aria-label="Sign out"
        title="Sign out"
        onClick={async () => {
          setBusy(true);
          setFailed(false);
          try {
            await signOut(async () => {
              onDone?.();
              if (stay) return;
              const state: SignedOutState = { signedOut: true };
              await navigate("/", { state });
            });
          } catch {
            setFailed(true);
          } finally {
            setBusy(false);
          }
        }}
      >
        <LogOut size={16} aria-hidden="true" />
        <span>Sign out</span>
      </button>
      {failed ? (
        <p role="alert" className="t-small text-fg-2 basis-full">
          Sign-out did not go through. Check your connection and try again.
        </p>
      ) : null}
    </>
  );
}

/** Shown in place of a sign-in form to someone already signed in. */
export function SignedInPanel({ user }: { user: SessionUser }) {
  const label = user.hasDeletionScheduled
    ? "See your account"
    : isAdminOnly(user)
      ? "Go to administration"
      : user.kind === null
        ? "Finish signing up"
        : "Go to my dashboard";

  return (
    <div className="mt-6 grid gap-4">
      <Notice tone="ok">You are signed in.</Notice>
      <div className="flex flex-wrap items-center gap-4">
        <Link to={accountPath(user)} className="btn btn-solid">
          {label}
          <ArrowUpRight size={16} aria-hidden="true" />
        </Link>
        <SignOutAction stay />
      </div>
    </div>
  );
}
