import { SET_PASSWORD_LINK_MINUTES } from "@shared/limits";
import { compose, type RenderedEmail, type TemplateContext, type TemplateData } from "./registry";

/**
 * Sent to a new sign-in address a member asked for in Account settings.
 * Payload: `link`, the confirm page with the raw token; the outbox row's
 * payload is emptied once the email is sent.
 */
export function renderEmailChangeConfirm(data: TemplateData, context: TemplateContext): RenderedEmail {
  return compose({
    subject: "Confirm your new MEST Network sign-in address",
    heading: "Confirm your new sign-in address",
    paragraphs: [
      "Someone signed in to a MEST Network account asked to sign in with this email address from now on.",
      "Use the button below to confirm it. Until you do, the account keeps its current address.",
    ],
    button: "Confirm this address",
    link: data.link,
    fallbackPath: "/network/settings/account",
    footer: `The link works once, for ${SET_PASSWORD_LINK_MINUTES} minutes. If you did not ask for this, ignore this email and nothing changes.`,
    context,
  });
}
