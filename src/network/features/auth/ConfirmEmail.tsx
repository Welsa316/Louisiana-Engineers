/**
 * The page the email-change link opens: `/confirm-email#token=...`. Opening
 * it changes nothing (mail scanners follow links); the member presses the
 * button, which posts the token once (`POST /api/auth/email-change/confirm`).
 * The token is read once and taken out of the address bar, as on the
 * set-password page.
 */

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "react-router";
import { ArrowUpRight, Check } from "lucide-react";
import type { EmailChangeConfirmed } from "@shared/types/auth";
import { api, isApiError } from "../../lib/api";
import { useMeta } from "../../lib/meta";
import { Notice } from "../../ui/ui";
import { networkOrServerText } from "./forms";
import { TOKEN_SHAPE, tokenFromLocation, useNoReferrer } from "./SetPassword";
import { AuthSide } from "./shared";

type State =
  | { step: "ready" }
  | { step: "busy" }
  | { step: "done"; signedIn: boolean }
  | { step: "invalid" }
  | { step: "taken" }
  | { step: "failed"; text: string };

export function ConfirmEmail() {
  useMeta({ title: "Confirm your new sign-in address", noindex: true });
  useNoReferrer();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [token] = useState(() => tokenFromLocation(location.search, location.hash));
  const [state, setState] = useState<State>(() => (token && TOKEN_SHAPE.test(token) ? { step: "ready" } : { step: "invalid" }));

  useEffect(() => {
    if (location.search || location.hash) {
      navigate({ pathname: location.pathname, search: "", hash: "" }, { replace: true, state: location.state });
    }
  }, [location, navigate]);

  const confirm = async () => {
    setState({ step: "busy" });
    try {
      const res = await api<EmailChangeConfirmed>("/auth/email-change/confirm", { method: "POST", body: { token } });
      setState({ step: "done", signedIn: res.signedIn });
      // Account settings shows the address; it is now the new one.
      void queryClient.invalidateQueries({ queryKey: ["auth", "account"] });
    } catch (error) {
      if (isApiError(error, "link_invalid")) setState({ step: "invalid" });
      else if (isApiError(error, "address_taken")) setState({ step: "taken" });
      else setState({ step: "failed", text: networkOrServerText(error) });
    }
  };

  const title =
    state.step === "done"
      ? "Your sign-in address is changed"
      : state.step === "invalid"
        ? "This link no longer works"
        : state.step === "taken"
          ? "That address is already in use"
          : "Confirm your new sign-in address";

  return (
    <div className="pn-auth">
      <AuthSide title="One address, yours.">
        <p className="t-lead text-fg-2 mt-6 max-w-[40ch]">
          Your sign-in address is how MEST Network knows it is you. It is never shown on your profile.
        </p>
      </AuthSide>
      <div className="pn-auth-form">
        <h1>{title}</h1>
        <div className="mt-6 grid gap-6">
          {state.step === "ready" || state.step === "busy" || state.step === "failed" ? (
            <>
              <p className="t-body text-fg-2">
                Confirm to sign in to MEST Network with the address this link was sent to. Your password stays the
                same, and every other device is signed out.
              </p>
              {state.step === "failed" ? (
                <div role="alert">
                  <Notice tone="warn">{state.text}</Notice>
                </div>
              ) : null}
              <div>
                <button type="button" className="btn btn-solid" disabled={state.step === "busy"} onClick={confirm}>
                  <Check size={16} aria-hidden="true" />
                  Use this address
                </button>
              </div>
            </>
          ) : null}

          {state.step === "done" ? (
            <>
              <div role="status">
                <Notice tone="ok">
                  From now on, sign in with the address this link was sent to. We let your old address know.
                </Notice>
              </div>
              <div>
                {state.signedIn ? (
                  <Link to="/settings/account" className="btn btn-solid">
                    Back to Account settings
                    <ArrowUpRight size={16} aria-hidden="true" />
                  </Link>
                ) : (
                  <Link to="/signin" className="btn btn-solid">
                    Sign in with the new address
                    <ArrowUpRight size={16} aria-hidden="true" />
                  </Link>
                )}
              </div>
            </>
          ) : null}

          {state.step === "invalid" || state.step === "taken" ? (
            <>
              <div role="alert">
                <Notice tone="warn">
                  {state.step === "invalid"
                    ? "Each link works once, for 60 minutes, and only the newest one counts. Ask again from Account settings."
                    : "Another account signed up with this address after you asked, so your address was not changed. Ask again with a different one."}
                </Notice>
              </div>
              <div>
                <Link to="/settings/account" className="btn btn-outline">
                  Account settings
                </Link>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
