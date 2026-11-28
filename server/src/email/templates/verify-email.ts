import { SET_PASSWORD_LINK_MINUTES } from "@shared/limits";
import { compose, type RenderedEmail, type TemplateContext, type TemplateData } from "./registry";

/**
 * Sent when someone joins with an address: confirming it and choosing a
 * password are one step. Payload: `link`, the set-password page with the raw
 * token; the outbox row's payload is emptied once the email is sent.
 */
export function renderVerifyEmail(data: TemplateData, context: TemplateContext): RenderedEmail {
  return compose({
    subject: "Confirm your email for MEST Network",
    heading: "Confirm your email",
    paragraphs: [
      "Someone asked to create a MEST Network account with this email address.",
      "Use the button below to confirm the address and set your password. That finishes creating your account.",
    ],
    button: "Set your password",
    link: data.link,
    fallbackPath: "/network/join",
    footer: `The link works once, for ${SET_PASSWORD_LINK_MINUTES} minutes. If you did not ask for this, you can ignore this email and no account is created.`,
    context,
  });
}
