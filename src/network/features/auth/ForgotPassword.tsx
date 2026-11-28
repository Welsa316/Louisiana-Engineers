/**
 * Forgot password: an email field that asks for a link to choose a new
 * password. The answer is the same whether or not an account uses the
 * address, so the screen that follows never says which. Accounts from
 * before passwords use this the first time, to set one.
 */

import { Link } from "react-router";
import { SessionPending } from "../../app/guards";
import { useMeta } from "../../lib/meta";
import { useSession } from "../../lib/session";
import { EmailLinkForm } from "./EmailLinkForm";
import { AuthSide, SignedInPanel } from "./shared";

export function ForgotPassword() {
  useMeta({ title: "Forgot your password" });
  const { user, status } = useSession();

  return (
    <div className="pn-auth">
      <AuthSide title="It happens.">
        <p className="t-lead text-fg-2 mt-6 max-w-[40ch]">
          Enter the address you sign in with and we will email you a link to choose a new password. The link works
          once, for 60 minutes.
        </p>
        <p className="t-small text-fg-2 mt-6 max-w-[40ch]">
          Joined before MEST Network used passwords? This is also how you set your first one.
        </p>
      </AuthSide>
      <div className="pn-auth-form">
        <h1>Forgot your password?</h1>
        {status === "loading" ? (
          <SessionPending />
        ) : user ? (
          <SignedInPanel user={user} />
        ) : (
          <>
            <p className="t-small text-fg-2 mt-2">
              Remembered it?{" "}
              <Link to="/signin" className="link link-quiet">
                Sign in
              </Link>
            </p>
            <div className="mt-6">
              <EmailLinkForm kind="forgot" submitLabel="Email me a link" />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
