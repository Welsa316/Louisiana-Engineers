/**
 * "Check your email": shown after a link was requested, from Join (confirm
 * the address and set a password) or from Forgot password (`?reset=1`,
 * choose a new one). The address arrives in router state from the form (it
 * never goes in the URL); opened directly, the page explains itself without
 * one. The reset copy never says an account exists. Sending another link
 * uses the same endpoint, so the hourly limit applies.
 */

import { useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { Mail } from "lucide-react";
import { useMeta } from "../../lib/meta";
import { Notice } from "../../ui/ui";
import { linkErrorText, requestEmailLink, type CheckEmailState } from "./forms";
import { AuthSide } from "./shared";

function stateEmail(state: unknown): string | null {
  if (state && typeof state === "object" && typeof (state as CheckEmailState).email === "string") {
    return (state as CheckEmailState).email;
  }
  return null;
}

export function CheckEmail() {
  useMeta({ title: "Check your email" });
  const email = stateEmail(useLocation().state);
  const [params] = useSearchParams();
  const reset = params.get("reset") === "1";
  const [resend, setResend] = useState<{ status: "idle" | "busy" | "sent" } | { status: "failed"; text: string }>({
    status: "idle",
  });

  const sent = reset ? (
    email ? (
      <>
        If an account uses <strong>{email}</strong>, we sent it a link to choose a new password. Open it on any device.
      </>
    ) : (
      <>If an account uses the address you entered, a link to choose a new password is on its way.</>
    )
  ) : email ? (
    <>
      We sent a link to <strong>{email}</strong>. Open it to confirm your address and choose your password.
    </>
  ) : (
    <>If you asked to join, a link to confirm your address and choose your password is on its way.</>
  );

  return (
    <div className="pn-auth">
      <AuthSide title={reset ? "A new password, one link away." : "One link, then your password."}>
        <p className="t-lead text-fg-2 mt-6 max-w-[40ch]">
          The link works once, for 60 minutes. It opens a page where you choose a password, and you are signed in
          straight after.
        </p>
      </AuthSide>
      <div className="pn-auth-form">
        <h1>Check your email</h1>
        <div className="mt-6">
          <Notice tone="ok" icon={<Mail size={18} aria-hidden="true" />}>
            {sent}
          </Notice>
        </div>

        <h2 className="t-heading mt-10">No email?</h2>
        <ul className="mt-4 grid gap-2 t-body text-fg-2">
          <li>It can take a minute or two to arrive.</li>
          <li>Look in your spam or promotions folder for a message from MEST Network.</li>
          <li>Check the address for a typing mistake.</li>
          {reset ? <li>No account uses that address? Join the network instead.</li> : null}
        </ul>

        <div className="mt-8 flex flex-wrap items-center gap-4">
          {email ? (
            <button
              type="button"
              className="btn btn-outline"
              disabled={resend.status === "busy"}
              onClick={async () => {
                setResend({ status: "busy" });
                try {
                  await requestEmailLink(reset ? "forgot" : "register", email);
                  setResend({ status: "sent" });
                } catch (error) {
                  setResend({ status: "failed", text: linkErrorText(error) });
                }
              }}
            >
              Send another link
            </button>
          ) : null}
          <Link to={reset ? "/forgot-password" : "/join"} className="link">
            {email ? "Use a different address" : reset ? "Ask for a new link" : "Join the network"}
          </Link>
          {reset ? (
            <Link to="/signin" className="link link-quiet">
              Back to sign in
            </Link>
          ) : (
            <Link to="/signin" className="link link-quiet">
              Already set a password? Sign in
            </Link>
          )}
        </div>

        <div aria-live="polite" className="mt-6">
          {resend.status === "sent" ? <Notice tone="ok">A new link is on its way.</Notice> : null}
        </div>
        {resend.status === "failed" ? (
          <div role="alert">
            <Notice tone="warn">{resend.text}</Notice>
          </div>
        ) : null}
      </div>
    </div>
  );
}
