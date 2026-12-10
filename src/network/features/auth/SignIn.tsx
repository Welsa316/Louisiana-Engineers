/**
 * Sign in: email and password, or Google when the server enables it. Every
 * failed password sign-in gets the same message, whether the address has an
 * account or not. Old emailed sign-in links come back here as `?error=link`,
 * and a canceled or failed Google sign-in as `?error=google`, each with its
 * own explanation.
 */

import { useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { ArrowUpRight } from "lucide-react";
import { loginSchema } from "@shared/schemas/auth";
import type { SignedInResponse } from "@shared/types/auth";
import { SessionPending } from "../../app/guards";
import { api, isApiError } from "../../lib/api";
import { useMeta } from "../../lib/meta";
import { usePublicConfig, useSession } from "../../lib/session";
import { Notice } from "../../ui/ui";
import { EMAIL_INVALID, EmailField, networkOrServerText, PasswordField, returnPath, useFinishSignIn } from "./forms";
import { AuthPromises, AuthSide, GoogleSignIn, SignedInPanel } from "./shared";

export type SignInError = "link" | "google";

/** The message for each failure the server can send back here. */
export const SIGN_IN_ERRORS: Record<SignInError, { title: string; body: string }> = {
  link: {
    title: "That link does not sign you in.",
    body: "Email links are now only for setting a password. Sign in below with your email and password. If you have not chosen a password yet, use Forgot your password? to get a link that sets one.",
  },
  google: {
    title: "Google sign-in did not finish.",
    body: "It may have been canceled, or that email address is already linked to a different Google account. Try again, or sign in with your email and password instead.",
  },
};

export const BAD_CREDENTIALS = "That email and password do not match.";
export const TOO_MANY_TRIES =
  "Too many sign-in attempts for this address or from this network. Wait up to an hour and try again, or use Forgot your password? to choose a new one now.";

export function signInError(value: string | null): SignInError | null {
  return value === "link" || value === "google" ? value : null;
}

export function SignIn() {
  useMeta({ title: "Sign in" });
  const { user, status } = useSession();
  const [params] = useSearchParams();
  const error = signInError(params.get("error"));
  const googleEnabled = usePublicConfig().data?.googleEnabled === true;

  return (
    <div className="pn-auth">
      <AuthSide title="Welcome back.">
        <p className="t-lead text-fg-2 mt-6 max-w-[40ch]">
          Sign in with the email address and password you chose when you joined. Or use a Google account if it is
          offered.
        </p>
        <AuthPromises />
      </AuthSide>
      <div className="pn-auth-form">
        <h1>Sign in</h1>
        {status === "loading" ? (
          <SessionPending />
        ) : user ? (
          <SignedInPanel user={user} />
        ) : (
          <>
            <p className="t-small text-fg-2 mt-2">
              New here?{" "}
              <Link to="/join" className="link link-quiet">
                Create an account
              </Link>
            </p>
            {error ? (
              <div role="alert" className="mt-6">
                <Notice tone="warn">
                  <strong>{SIGN_IN_ERRORS[error].title}</strong> {SIGN_IN_ERRORS[error].body}
                </Notice>
              </div>
            ) : null}
            <GoogleSignIn />
            <div className={googleEnabled ? undefined : "mt-6"}>
              <PasswordSignInForm />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function PasswordSignInForm() {
  const finish = useFinishSignIn();
  const from = returnPath(useLocation().state);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ email: string | null; password: string | null }>({ email: null, password: null });
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure(null);
    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) {
      const paths = new Set(parsed.error.issues.map((issue) => issue.path[0]));
      const next = {
        email: paths.has("email") ? EMAIL_INVALID : null,
        password: paths.has("password") ? (password === "" ? "Enter your password." : "Use at most 200 characters.") : null,
      };
      setErrors(next);
      (next.email ? emailRef : passwordRef).current?.focus();
      return;
    }
    setErrors({ email: null, password: null });

    setBusy(true);
    try {
      const res = await api<SignedInResponse>("/auth/login", { method: "POST", body: parsed.data });
      await finish(res.redirect, from);
    } catch (error) {
      if (isApiError(error, "bad_credentials")) setFailure(BAD_CREDENTIALS);
      else if (isApiError(error, "rate_limited")) setFailure(TOO_MANY_TRIES);
      else if (isApiError(error, "validation")) setFailure(BAD_CREDENTIALS);
      else setFailure(networkOrServerText(error));
      passwordRef.current?.focus();
      passwordRef.current?.select();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="pn-form" noValidate onSubmit={submit}>
      <EmailField value={email} onChange={setEmail} error={errors.email} inputRef={emailRef} />
      <div>
        <PasswordField
          label="Password"
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
          error={errors.password}
          inputRef={passwordRef}
        />
        <p className="t-small mt-3">
          <Link to="/forgot-password" className="link link-quiet">
            Forgot your password?
          </Link>
        </p>
      </div>
      {failure ? (
        <div role="alert">
          <Notice tone="warn">{failure}</Notice>
        </div>
      ) : null}
      <button type="submit" className="btn btn-solid" disabled={busy} aria-busy={busy || undefined}>
        {busy ? "Signing in" : "Sign in"}
        <ArrowUpRight size={16} aria-hidden="true" />
      </button>
    </form>
  );
}
