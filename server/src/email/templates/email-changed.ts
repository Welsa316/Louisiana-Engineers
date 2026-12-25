import { compose, type RenderedEmail, type TemplateContext } from "./registry";

/**
 * Sent to the old address once a change of sign-in address is confirmed.
 * Carries nothing: not even the new address, which this inbox may no
 * longer be entitled to see.
 */
export function renderEmailChanged(_data: unknown, context: TemplateContext): RenderedEmail {
  return compose({
    subject: "Your MEST Network sign-in address was changed",
    heading: "Your sign-in address was changed",
    paragraphs: [
      "The MEST Network account that used this email address now signs in with a different one. This address no longer signs in to it.",
      "If you made this change, there is nothing else to do. If you did not, contact the MEST organizers straight away so they can secure the account.",
    ],
    button: "Contact the organizers",
    link: null,
    fallbackPath: "/contact",
    footer: "You are getting this because the change affects your account's security.",
    context,
  });
}
