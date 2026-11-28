import { SET_PASSWORD_LINK_MINUTES } from "@shared/limits";
import { compose, type RenderedEmail, type TemplateContext, type TemplateData } from "./registry";

/**
 * Sent when the owner of an account asks to reset the password, or tries to
 * join again with an address that already has one. Payload: `link`, the
 * set-password page with the raw token; the outbox row's payload is emptied
 * once the email is sent.
 */
export function renderPasswordReset(data: TemplateData, context: TemplateContext): RenderedEmail {
  return compose({
    subject: "Reset your MEST Network password",
    heading: "Reset your password",
    paragraphs: [
      "Someone asked to reset the password for the MEST Network account that uses this email address.",
      "Use the button below to choose a new password. Choosing one signs you out everywhere else.",
    ],
    button: "Choose a new password",
    link: data.link,
    fallbackPath: "/network/forgot-password",
    footer: `The link works once, for ${SET_PASSWORD_LINK_MINUTES} minutes. If you did not ask for this, you can ignore this email and your password stays the same.`,
    context,
  });
}
