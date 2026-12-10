/**
 * Pieces the sign-in screens share: the email and password fields, the
 * calls that ask for an emailed link, plain-language error text, and the
 * step that finishes a sign-in (forget the previous account's answers, read
 * the new session, go where the server said).
 */

import { hashKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useId, useState, type Ref } from "react";
import { useNavigate } from "react-router";
import { Eye, EyeOff } from "lucide-react";
import type { MeResponse, SignInRedirect } from "@shared/types/auth";
import { api, isApiError, type ApiError } from "../../lib/api";
import { queryKeys } from "../../lib/query";
import { Input } from "../../ui/ui";

/** What the check-email screen is told (in router state, never in the URL). */
export interface CheckEmailState {
  email: string;
}

export type LinkKind = "register" | "forgot";

/** Asks for the emailed set-password link. The server answers 202 whether or not an account exists. */
export async function requestEmailLink(kind: LinkKind, email: string): Promise<string> {
  await api(kind === "register" ? "/auth/register" : "/auth/forgot", { method: "POST", body: { email } });
  return email;
}

/** Plain-language text for a failed link request. */
export function linkErrorText(error: unknown): string {
  if (isApiError(error, "rate_limited")) {
    return "Too many emails were requested for this address or from this network in the last hour. Wait a while, then try again.";
  }
  if (isApiError(error, "validation")) return "Enter a valid email address, like name@example.com.";
  return networkOrServerText(error);
}

export function networkOrServerText(error: unknown): string {
  if (isApiError(error, "network")) return "We could not reach MEST Network. Check your connection and try again.";
  return "Something went wrong on our side. Try again in a few minutes.";
}

/** The first server message for one field of a validation error, if any. */
export function fieldIssue(error: unknown, field: string): string | null {
  if (!isApiError(error, "validation")) return null;
  const issue = (error as ApiError).issues.find((i) => i.path[0] === field);
  return issue?.message ?? null;
}

export const EMAIL_INVALID = "Enter a valid email address, like name@example.com.";

/** A server redirect (`/network/me`) as a path inside the router, whose basename is `/network`. */
export function routerPath(redirect: SignInRedirect): string {
  return redirect.slice("/network".length) || "/";
}

/**
 * The page a member was sent to sign in from (router state `from`, set by
 * the guards and by "Sign in to request mentorship"), if it is a path inside
 * the network. Anything else, including the auth pages themselves, is ignored.
 */
export function returnPath(state: unknown): string | null {
  const from = typeof state === "object" && state !== null ? (state as { from?: unknown }).from : undefined;
  if (typeof from !== "string" || !from.startsWith("/") || from.startsWith("//") || from.includes("\\")) return null;
  const path = from.split(/[?#]/)[0];
  if (["/signin", "/join", "/check-email", "/forgot-password", "/set-password"].includes(path)) return null;
  return from;
}

/**
 * Finishes a sign-in the server has accepted: drops every cached answer from
 * before (another account may have been signed in on this browser), reads
 * the new session so the guards see it, then goes to the landing page. When
 * the server lands an ordinary member on Home and they came from a page
 * (`from`), they go back to that page instead; onboarding, the deletion
 * screen and the admin landing always win.
 */
export function useFinishSignIn(): (redirect: SignInRedirect, from?: string | null) => Promise<void> {
  const client = useQueryClient();
  const navigate = useNavigate();
  return useCallback(
    async (redirect: SignInRedirect, from?: string | null) => {
      const sessionHash = hashKey(queryKeys.session);
      client.removeQueries({ predicate: (query) => query.queryHash !== sessionHash });
      await client.fetchQuery({
        queryKey: queryKeys.session,
        queryFn: () => api<MeResponse>("/auth/me"),
        staleTime: 0,
      });
      navigate(redirect === "/network/me" && from ? from : routerPath(redirect), { replace: true });
    },
    [client, navigate],
  );
}

/* -------------------------------------------------------------- fields */

export function EmailField({
  value,
  onChange,
  error,
  inputRef,
  autoFocus,
  label = "Email",
}: {
  /** "Email" unless the form asks for a particular address. */
  label?: string;
  value: string;
  onChange: (value: string) => void;
  error: string | null;
  inputRef?: Ref<HTMLInputElement>;
  autoFocus?: boolean;
}) {
  const inputId = useId();
  const errorId = useId();
  return (
    <div className="field">
      <label className="field-label pn-field-label t-small" htmlFor={inputId}>
        {label}
      </label>
      <Input
        ref={inputRef}
        id={inputId}
        type="email"
        name="email"
        autoComplete="email"
        inputMode="email"
        autoCapitalize="none"
        spellCheck={false}
        required
        autoFocus={autoFocus}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(e) => onChange(e.target.value)}
        placeholder="you@example.com"
      />
      {error ? (
        <p id={errorId} role="alert" className="field-error t-small">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A password field with a show and hide toggle. `hint` sits under it and is
 * read with it (the rule for a new password); an error replaces nothing and
 * is announced.
 */
export function PasswordField({
  label,
  value,
  onChange,
  autoComplete,
  error,
  hint,
  inputRef,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: "current-password" | "new-password";
  error: string | null;
  hint?: string;
  inputRef?: Ref<HTMLInputElement>;
  autoFocus?: boolean;
}) {
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const [shown, setShown] = useState(false);
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="field">
      <label className="field-label pn-field-label t-small" htmlFor={inputId}>
        {label}
      </label>
      <div className="pn-password">
        <Input
          ref={inputRef}
          id={inputId}
          type={shown ? "text" : "password"}
          name={autoComplete === "new-password" ? "new-password" : "password"}
          autoComplete={autoComplete}
          autoCapitalize="none"
          spellCheck={false}
          required
          autoFocus={autoFocus}
          value={value}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          className="btn btn-ghost btn-sm pn-password-toggle"
          aria-controls={inputId}
          onClick={() => setShown((value) => !value)}
        >
          {shown ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
          {shown ? "Hide" : "Show"}
          <span className="sr-only"> password</span>
        </button>
      </div>
      {hint ? (
        <p id={hintId} className="pn-field-hint">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="field-error t-small">
          {error}
        </p>
      ) : null}
    </div>
  );
}
