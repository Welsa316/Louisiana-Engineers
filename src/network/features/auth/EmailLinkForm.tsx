/**
 * The email field and button that ask for an emailed link, shared by Join
 * (a link to confirm the address and set a password) and Forgot password (a
 * link to choose a new one). The server answers 202 for any well-formed
 * address, so the form cannot reveal whether an account exists; the only
 * refusals are an invalid address and the hourly limit. On success the
 * person goes to /check-email with the address in router state, never in
 * the URL.
 */

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { ArrowUpRight } from "lucide-react";
import { emailOnlySchema } from "@shared/schemas/auth";
import { Notice } from "../../ui/ui";
import { EMAIL_INVALID, EmailField, linkErrorText, requestEmailLink, type CheckEmailState, type LinkKind } from "./forms";

export function EmailLinkForm({
  kind,
  submitLabel,
  beforeSend,
  children,
}: {
  kind: LinkKind;
  submitLabel: string;
  /** Runs first; return false to stop (Join checks its own fields here). */
  beforeSend?: () => boolean;
  /** Extra fields shown above the email field. */
  children?: ReactNode;
}) {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSendError(null);
    const parsed = emailOnlySchema.safeParse({ email });
    setFieldError(parsed.success ? null : EMAIL_INVALID);
    const ready = beforeSend ? beforeSend() : true;
    // When only the email is wrong, put the cursor back in it. (When the
    // caller's own fields are missing too, it has already focused the first.)
    if (!parsed.success && ready) inputRef.current?.focus();
    if (!parsed.success || !ready) return;

    setBusy(true);
    try {
      const sentTo = await requestEmailLink(kind, parsed.data.email);
      navigate(kind === "forgot" ? "/check-email?reset=1" : "/check-email", {
        state: { email: sentTo } satisfies CheckEmailState,
      });
    } catch (error) {
      setSendError(linkErrorText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="pn-form" noValidate onSubmit={submit}>
      {children}
      <EmailField value={email} onChange={setEmail} error={fieldError} inputRef={inputRef} />
      {sendError ? (
        <div role="alert">
          <Notice tone="warn">{sendError}</Notice>
        </div>
      ) : null}
      <button type="submit" className="btn btn-solid" disabled={busy} aria-busy={busy || undefined}>
        {busy ? "Sending" : submitLabel}
        <ArrowUpRight size={16} aria-hidden="true" />
      </button>
    </form>
  );
}
