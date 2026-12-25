/**
 * The gate the emailed link opens: `/set-password#token=...`. The token
 * rides in the fragment, which browsers never send to a server, so it stays
 * out of edge and access logs; links sent before that carried `?token=`,
 * which is still read. Either way the token is read once and taken out of
 * the address bar (history.replaceState through the router), so it does
 * not sit in history, and the page sends no
 * Referer anywhere (the server's Referrer-Policy header, and a referrer
 * meta tag while the page is open). One new-password field; submitting
 * sets the password, which also confirms the address, and signs this
 * browser in. A link that is malformed, used or expired gets a clear way to
 * ask for a new one.
 */

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { ArrowUpRight } from "lucide-react";
import { passwordLimits } from "@shared/limits";
import { newPasswordSchema } from "@shared/schemas/auth";
import type { SignedInResponse } from "@shared/types/auth";
import { api, isApiError } from "../../lib/api";
import { useMeta } from "../../lib/meta";
import { Notice } from "../../ui/ui";
import { fieldIssue, networkOrServerText, PasswordField, useFinishSignIn } from "./forms";
import { AuthSide } from "./shared";

/** 32 random bytes as base64url, as the server makes them. */
export const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export const PASSWORD_RULE = `At least ${passwordLimits.min} characters. A few words that mean something to you, but not to anyone else, make a strong one.`;

/** Puts `<meta name="referrer" content="no-referrer">` in the head while the page is open. */
export function useNoReferrer() {
  useLayoutEffect(() => {
    const existing = document.head.querySelector<HTMLMetaElement>('meta[name="referrer"]');
    const previous = existing?.getAttribute("content") ?? null;
    const meta = existing ?? document.head.appendChild(Object.assign(document.createElement("meta"), { name: "referrer" }));
    meta.setAttribute("content", "no-referrer");
    return () => {
      if (previous === null) meta.remove();
      else meta.setAttribute("content", previous);
    };
  }, []);
}

/** The token from the fragment (`#token=`), or from the query of an older link. */
export function tokenFromLocation(search: string, hash: string): string | null {
  return new URLSearchParams(hash.replace(/^#/, "")).get("token") ?? new URLSearchParams(search).get("token");
}

export function SetPassword() {
  useMeta({ title: "Set your password" });
  useNoReferrer();
  const location = useLocation();
  const navigate = useNavigate();
  // Read once: the URL loses the token straight after.
  const [token] = useState(() => tokenFromLocation(location.search, location.hash));
  const [invalid, setInvalid] = useState(() => !token || !TOKEN_SHAPE.test(token));

  useEffect(() => {
    if (location.search || location.hash) {
      navigate({ pathname: location.pathname, search: "", hash: "" }, { replace: true, state: location.state });
    }
  }, [location, navigate]);

  return (
    <div className="pn-auth">
      <AuthSide title="Almost there.">
        <p className="t-lead text-fg-2 mt-6 max-w-[40ch]">
          Choose the password you will sign in with. MEST keeps it only in a scrambled form that cannot be turned back
          into your password.
        </p>
      </AuthSide>
      <div className="pn-auth-form">
        <h1>{invalid ? "This link no longer works" : "Choose your password"}</h1>
        {invalid || !token ? <InvalidLink /> : <NewPasswordForm token={token} onInvalid={() => setInvalid(true)} />}
      </div>
    </div>
  );
}

function InvalidLink() {
  return (
    <div className="mt-6 grid gap-6">
      <div role="alert">
        <Notice tone="warn">
          Each link works once, for 60 minutes. Ask for a new link and open it from the newest email.
        </Notice>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <Link to="/forgot-password" className="btn btn-solid">
          Get a new link
          <ArrowUpRight size={16} aria-hidden="true" />
        </Link>
        <Link to="/signin" className="link link-quiet">
          Back to sign in
        </Link>
      </div>
    </div>
  );
}

function NewPasswordForm({ token, onInvalid }: { token: string; onInvalid: () => void }) {
  const finish = useFinishSignIn();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure(null);
    const parsed = newPasswordSchema.safeParse(password);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ? `${parsed.error.issues[0].message}.` : PASSWORD_RULE);
      inputRef.current?.focus();
      return;
    }
    setError(null);

    setBusy(true);
    try {
      const res = await api<SignedInResponse>("/auth/password", { method: "POST", body: { token, password } });
      await finish(res.redirect);
    } catch (caught) {
      if (isApiError(caught, "link_invalid")) {
        onInvalid();
        return;
      }
      const issue = fieldIssue(caught, "password");
      if (issue) {
        setError(`${issue}.`);
        inputRef.current?.focus();
      } else {
        setFailure(networkOrServerText(caught));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="pn-form mt-6" noValidate onSubmit={submit}>
      <PasswordField
        label="New password"
        value={password}
        onChange={setPassword}
        autoComplete="new-password"
        hint={PASSWORD_RULE}
        error={error}
        inputRef={inputRef}
      />
      {failure ? (
        <div role="alert">
          <Notice tone="warn">{failure}</Notice>
        </div>
      ) : null}
      <button type="submit" className="btn btn-solid" disabled={busy} aria-busy={busy || undefined}>
        {busy ? "Saving" : "Set password and continue"}
        <ArrowUpRight size={16} aria-hidden="true" />
      </button>
    </form>
  );
}
