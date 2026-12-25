/**
 * Settings, Account (03 section 10; 02 section 8): signing in and out
 * (a link to change the password, changing the sign-in address, Sign out),
 * a copy of your data, and
 * deleting the account. Deleting asks the member to type their first name
 * (step 1), then `POST /api/me/deletion` hides the profile at once, closes
 * waiting requests and starts the 14-day grace period; the session then
 * says a deletion is scheduled, and the app shows only the grace screen.
 */

import { useId, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import type { AccountSignIn } from "@shared/types/auth";
import { AtSign, Download, KeyRound } from "lucide-react";
import { confirmsDeletion, DELETION_FALLBACK_WORD } from "@shared/schemas/account";
import { limits } from "@shared/limits";
import { EMAIL_INVALID, EmailField, fieldIssue, networkOrServerText, PasswordField } from "../auth/forms";
import { SignOutAction } from "../auth/shared";
import { isAdminOnly } from "../../lib/admin-only";
import { api, isApiError } from "../../lib/api";
import { useMeta } from "../../lib/meta";
import { useSession } from "../../lib/session";
import { Card, Input, Notice, PageHead } from "../../ui/ui";
import { settingsErrorText, useOwnProfile } from "./api";
import { deletionErrorText, useRequestDeletion } from "./deletion-api";

export function AccountSettings() {
  useMeta({ title: "Account settings" });
  const { user } = useSession();
  const profile = useOwnProfile();

  return (
    <>
      <PageHead
        kicker="Account"
        title="Your data and your account."
        lead="Change your password or sign out, take a copy of what MEST Network holds about you, or delete your account."
      />
      {profile.error ? (
        <div role="alert" className="mt-8">
          <Notice tone="warn">{settingsErrorText(profile.error)}</Notice>
        </div>
      ) : !profile.data ? (
        <p className="mt-8 t-small text-fg-2">Loading your account</p>
      ) : (
        <div className="pn-split mt-8">
          <div className="grid grid-cols-1 gap-6 min-w-0">
            <SignInCard />
            <ExportCard />
            <DeleteCard firstName={profile.data.firstName} />
          </div>
          <aside className="grid grid-cols-1 gap-6 min-w-0" aria-label="What deleting keeps">
            <Card title="What stays after deletion" lift>
              <ul className="grid gap-3 t-small text-fg-2">
                <li>
                  Requests you took part in stay in the other person&rsquo;s history, under the name &ldquo;Former
                  member&rdquo; and without anything you wrote.
                </li>
                <li>Counts MEST uses for its program statistics, with no name attached.</li>
                <li>Reports you filed, without your name, so moderation decisions keep their record.</li>
              </ul>
            </Card>
            {user && isAdminOnly(user) ? null : (
              <Card title="Need a break instead?">
                <p className="t-small text-fg-2">
                  You can hide your profile or pause mentorship under Privacy and contact or Mentorship. Nothing is
                  deleted and you can come back at any time.
                </p>
              </Card>
            )}
          </aside>
        </div>
      )}
    </>
  );
}

/**
 * Changing the password goes through the same emailed link as a forgotten
 * one, sent to the account's own address (`POST /api/auth/password-link`),
 * so a borrowed session cannot change the password on its own.
 */
const ACCOUNT_SIGN_IN_KEY = ["auth", "account"] as const;

function SignInCard() {
  const account = useQuery({ queryKey: ACCOUNT_SIGN_IN_KEY, queryFn: () => api<AccountSignIn>("/auth/account") });
  const [link, setLink] = useState<"idle" | "busy" | "sent" | "limited" | "failed">("idle");
  const sendLink = async () => {
    setLink("busy");
    try {
      await api("/auth/password-link", { method: "POST", body: {} });
      setLink("sent");
    } catch (error) {
      setLink(isApiError(error, "rate_limited") ? "limited" : "failed");
    }
  };
  return (
    <Card title="Signing in">
      <p className="t-small text-fg-2">
        To change your password, we email a link to the address you sign in with. It works once, for 60 minutes. Signed
        in with Google? The same link lets you add a password.
      </p>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-outline btn-sm" disabled={link === "busy"} onClick={sendLink}>
          <KeyRound size={16} aria-hidden="true" />
          {link === "sent" ? "Send another link" : "Email me a link to change my password"}
        </button>
        <SignOutAction className="btn btn-ghost btn-sm" />
      </div>
      <div aria-live="polite" className="mt-4 empty:hidden">
        {link === "sent" ? <Notice tone="ok">The link is on its way to your sign-in address.</Notice> : null}
        {link === "limited" ? <Notice tone="warn">Too many links were sent in the last hour. Try again later.</Notice> : null}
        {link === "failed" ? (
          <Notice tone="warn">We could not send the link. Check your connection and try again.</Notice>
        ) : null}
      </div>
      <ChangeAddress email={account.data?.email ?? null} hasPassword={account.data?.hasPassword ?? true} />
    </Card>
  );
}

/**
 * Moving the account to another sign-in address (`POST /api/auth/email-change`).
 * Nothing changes until the member opens the link sent to the new address,
 * so the confirmation says where to look and that the old address still
 * works meanwhile.
 */
function ChangeAddress({ email: current, hasPassword }: { email: string | null; hasPassword: boolean }) {
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ email: string | null; password: string | null }>({ email: null, password: null });
  const [state, setState] = useState<{ step: "idle" | "busy" } | { step: "sent"; email: string } | { step: "failed"; text: string }>({
    step: "idle",
  });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const address = email.trim();
    if (!address) {
      setErrors({ email: EMAIL_INVALID, password: null });
      return;
    }
    setErrors({ email: null, password: null });
    setState({ step: "busy" });
    try {
      await api("/auth/email-change", { method: "POST", body: { email: address, password } });
      setState({ step: "sent", email: address });
      setOpen(false);
      requestAnimationFrame(() => toggleRef.current?.focus());
      setPassword("");
      setEmail("");
    } catch (error) {
      const emailIssue = fieldIssue(error, "email");
      const passwordIssue = fieldIssue(error, "password");
      if (emailIssue || passwordIssue) {
        setErrors({ email: emailIssue, password: passwordIssue });
        setState({ step: "idle" });
      } else if (isApiError(error, "rate_limited")) {
        setState({ step: "failed", text: "Too many tries in the last hour. Wait a while, then try again." });
      } else {
        setState({ step: "failed", text: networkOrServerText(error) });
      }
    }
  };

  return (
    <div className="pn-account-address mt-6 pt-6">
      <h3 className="t-body font-medium">Your sign-in address</h3>
      {current ? (
        <p className="t-body mt-2 pn-account-email">{current}</p>
      ) : null}
      <p className="t-small text-fg-2 mt-2">
        Only you see this address; it is never shown on your profile. To sign in with a different one, we send a link
        to the new address. Your address changes when you open it, and every other device is signed out.
      </p>
      {state.step === "sent" ? (
        <div role="status" className="mt-4">
          <Notice tone="ok">
            We sent a link to <strong>{state.email}</strong>. Open it within 60 minutes to finish. Until then, keep
            signing in with your current address.
          </Notice>
        </div>
      ) : null}
      {open ? (
        <form className="pn-form mt-5 grid gap-5 max-w-md" noValidate onSubmit={submit}>
          <EmailField label="New sign-in address" value={email} onChange={setEmail} error={errors.email} autoFocus />
          {hasPassword ? (
            <PasswordField
              label="Current password"
              value={password}
              onChange={setPassword}
              autoComplete="current-password"
              error={errors.password}
            />
          ) : null}
          {state.step === "failed" ? (
            <div role="alert">
              <Notice tone="warn">{state.text}</Notice>
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" className="btn btn-solid btn-sm" disabled={state.step === "busy"}>
              Send a confirmation link
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setOpen(false);
                // The toggle comes back in the form's place; keep focus there.
                requestAnimationFrame(() => toggleRef.current?.focus());
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          className="btn btn-outline btn-sm mt-4"
          ref={toggleRef}
          onClick={() => {
            setOpen(true);
            if (state.step !== "sent") setState({ step: "idle" });
          }}
        >
          <AtSign size={16} aria-hidden="true" />
          {state.step === "sent" ? "Use a different address" : "Change sign-in address"}
        </button>
      )}
    </div>
  );
}

function ExportCard() {
  return (
    <Card title="Download your data">
      <p className="t-small text-fg-2">
        One file with your profile, settings, the requests you sent and received, your mentorships, your notifications
        and the account history MEST keeps about you. Other members appear by name only.
      </p>
      <div className="mt-5">
        <a href="/api/me/export" className="btn btn-outline btn-sm" download>
          <Download size={16} aria-hidden="true" />
          Download my data
        </a>
      </div>
    </Card>
  );
}

function DeleteCard({ firstName }: { firstName: string | null }) {
  const navigate = useNavigate();
  const request = useRequestDeletion();
  const [typed, setTyped] = useState("");
  const [attempted, setAttempted] = useState(false);
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();

  const word = firstName?.trim() || DELETION_FALLBACK_WORD;
  const matches = confirmsDeletion(typed, firstName);
  const localError = attempted && !matches ? `Type ${word} to confirm.` : null;
  const error = localError ?? (request.error ? deletionErrorText(request.error) : null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setAttempted(true);
    if (!matches || request.isPending) return;
    request.mutate(typed.trim(), {
      onSuccess: () => navigate("/scheduled-for-deletion", { replace: true }),
    });
  };

  return (
    <Card title="Delete your account">
      <ol className="pn-ledger t-small text-fg-2">
        <li className="py-3">Your profile leaves the directory at once and mentoring is turned off.</li>
        <li className="py-3">
          Requests still waiting are closed. People who asked you are told you left; requests you sent are withdrawn.
        </li>
        <li className="py-3">
          For 14 days you can change your mind: sign in and choose Keep my account, and everything comes back as it was.
        </li>
        <li className="py-3">
          After that your profile, details, contact information, saved profiles and notifications are deleted, and your
          sign-in address is removed. This cannot be undone.
        </li>
      </ol>
      <form className="mt-5 grid gap-4" onSubmit={submit} noValidate>
        <div className="field">
          <label className="field-label pn-field-label t-small" htmlFor={inputId}>
            <span>
              Type <strong className="text-fg">{word}</strong> to confirm
            </span>
          </label>
          <Input
            id={inputId}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            maxLength={limits.name.max}
            aria-describedby={error ? `${hintId} ${errorId}` : hintId}
            aria-invalid={localError ? true : undefined}
          />
          <p id={hintId} className="pn-field-hint">
            {firstName ? "Your first name as it appears on your profile." : "You have no name on your profile yet."}
          </p>
        </div>
        {error ? (
          <div id={errorId} role="alert">
            <Notice tone="warn">{error}</Notice>
          </div>
        ) : null}
        <div>
          <button type="submit" className="btn btn-danger btn-sm" disabled={request.isPending}>
            {request.isPending ? "Deleting" : "Delete my account"}
          </button>
        </div>
      </form>
    </Card>
  );
}
