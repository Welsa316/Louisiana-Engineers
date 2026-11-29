import { htmlLayout, text, type RenderedEmail, type TemplateData } from "./registry";

/**
 * A message from the site's contact form, to the organizers' address.
 * Payload: `name`, `reply_to` (the sender's address, used as the email's
 * Reply-To so answering goes straight back), `subject`, `message`. The outbox
 * row's payload is emptied once the email is sent.
 */
export function renderContactMessage(data: TemplateData): RenderedEmail {
  const name = oneLine(text(data.name));
  const replyTo = oneLine(text(data.reply_to));
  const subject = oneLine(text(data.subject));
  const message = text(data.message);
  const lines = message.split(/\r?\n/);
  const footer = `Sent from the contact form at mestnola.com/contact. Reply to this email to answer ${name || "the sender"} at ${replyTo}.`;
  return {
    subject: `Contact form: ${subject}`.slice(0, 160),
    text: [`From: ${name} <${replyTo}>`, `Subject: ${subject}`, "", message, "", footer].join("\n"),
    html: htmlLayout({
      heading: subject || "Contact form",
      paragraphs: [`From ${name} (${replyTo})`, ...lines],
      footer,
    }),
    ...(isAddress(replyTo) ? { replyTo } : {}),
  };
}

/** Header-bound text: no line breaks, collapsed whitespace. */
function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function isAddress(value: string): boolean {
  return /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(value);
}
