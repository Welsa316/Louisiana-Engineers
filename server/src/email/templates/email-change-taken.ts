import { compose, type RenderedEmail, type TemplateContext } from "./registry";

/**
 * Sent to an address that another account asked to move to, when this
 * address already has a MEST Network account. The member who asked gets the
 * same answer as for a free address, so only this inbox learns it is taken.
 */
export function renderEmailChangeTaken(_data: unknown, context: TemplateContext): RenderedEmail {
  return compose({
    subject: "This address already signs in to MEST Network",
    heading: "This address already has an account",
    paragraphs: [
      "Someone signed in to a MEST Network account asked to sign in with this email address instead. This address already belongs to another MEST Network account, so nothing was changed.",
      "If that was you, sign in with this address, or choose a different one for the other account.",
    ],
    button: "Sign in",
    link: null,
    fallbackPath: "/network/signin",
    footer: "If you did not ask for this, you can ignore this email. Your account is unchanged.",
    context,
  });
}
