import { useId, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import { contactLimits } from "@shared/limits";
import { Header } from "./Header";
import { Footer } from "./Footer";
import { WhatsAppButton } from "./WhatsAppButton";
import { useMotion } from "../hooks/useMotion";
import { contact, whatsappGroup } from "../content/site";

/** What a message is about; the choice becomes the email's subject. */
const TOPICS = [
  "A general question",
  "Events",
  "Membership and the network",
  "Mentoring",
  "Speaking or partnering with MEST",
  "Something else",
] as const;

type Field = "name" | "email" | "topic" | "message";
type Errors = Partial<Record<Field, string>>;
type Status =
  | { tone: "idle" }
  | { tone: "busy" }
  | { tone: "sent"; name: string }
  | { tone: "error"; message: string };

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const length = (s: string) => Array.from(s).length;

/** Field messages from a `400 { code: 'validation', issues }` answer. */
function serverErrors(issues: unknown): Errors {
  const out: Errors = {};
  if (!Array.isArray(issues)) return out;
  for (const issue of issues as { path?: unknown[]; message?: string }[]) {
    const key = issue.path?.[0];
    const field: Field | null = key === "subject" ? "topic" : key === "name" || key === "email" || key === "message" ? key : null;
    if (field && !out[field]) out[field] = issue.message ?? "Check this field.";
  }
  return out;
}

/** /contact: a general message to the organizers, sent to the address the site lists. */
export default function ContactPage() {
  const root = useRef<HTMLDivElement>(null);
  useMotion(root);
  const id = useId();
  const [status, setStatus] = useState<Status>({ tone: "idle" });
  const [errors, setErrors] = useState<Errors>({});
  const heading = useRef<HTMLHeadingElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get("name") ?? "").trim();
    const email = String(data.get("email") ?? "").trim();
    const topic = String(data.get("topic") ?? "");
    const message = String(data.get("message") ?? "").trim();
    const website = String(data.get("website") ?? "");

    const next: Errors = {};
    if (!name) next.name = "Please enter your name.";
    if (!emailPattern.test(email)) next.email = "Please enter a valid email address, so we can reply.";
    if (!topic) next.topic = "Please choose what your message is about.";
    if (length(message) < contactLimits.message.min) {
      next.message = `Please write a little more (at least ${contactLimits.message.min} characters).`;
    }
    setErrors(next);
    const first = Object.keys(next)[0];
    if (first) {
      form.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
      return;
    }

    setStatus({ tone: "busy" });
    try {
      const response = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ name, email, subject: topic, message, website }),
      });
      if (response.status === 202) {
        form.reset();
        setStatus({ tone: "sent", name: name.split(/\s+/)[0] });
        // The form is replaced by the confirmation; move focus to it.
        requestAnimationFrame(() => heading.current?.focus());
        return;
      }
      const body = (await response.json().catch(() => ({}))) as { code?: string; issues?: unknown };
      if (response.status === 400 && body.code === "validation") {
        const fromServer = serverErrors(body.issues);
        setErrors(fromServer);
        setStatus({ tone: "idle" });
        const field = Object.keys(fromServer)[0];
        if (field) form.querySelector<HTMLElement>(`[name="${field}"]`)?.focus();
        return;
      }
      setStatus({
        tone: "error",
        message:
          response.status === 429
            ? `You have sent several messages in a short time. Please try again later, or email ${contact.email} directly.`
            : `Your message could not be sent just now. Please try again in a moment, or email ${contact.email} directly.`,
      });
    } catch {
      setStatus({
        tone: "error",
        message: `Your message could not be sent. Check your connection and try again, or email ${contact.email} directly.`,
      });
    }
  }

  // A field's message goes as soon as the person edits that field.
  const clearError = (event: FormEvent<HTMLFormElement>) => {
    const name = (event.target as HTMLInputElement).name as Field;
    if (errors[name]) setErrors(({ [name]: _cleared, ...rest }) => rest);
  };

  const describe = (field: Field) => (errors[field] ? `${id}-${field}-error` : undefined);
  const fieldError = (field: Field) =>
    errors[field] ? (
      <span id={`${id}-${field}-error`} className="t-small field-error block">
        {errors[field]}
      </span>
    ) : null;

  return (
    <div ref={root} id="top">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <Header />
      <main id="main" className="contact-page">
        <section className="section" aria-labelledby="contact-title">
          <div className="shell">
            <div className="section-head" data-reveal>
              <h1 className="t-label" id="contact-title">
                Contact
              </h1>
            </div>

            <div className="mt-14 md:mt-20">
              <p className="t-display-lg" data-split style={{ maxWidth: "11em" }}>
                Write to the people who run MEST.
              </p>
            </div>

            {/* Phones read the lead, then the form, then the other ways in;
                desktop keeps the lead and channels on the left, the form on the right. */}
            <div className="grid-12 mt-12 md:mt-20 gap-y-14 lg:grid-rows-[auto_1fr]">
              <div className="col-span-12 lg:col-span-5 lg:row-start-1">
                <p className="t-lead measure" data-reveal>
                  Questions about events, membership, mentoring, or speaking at a MEST gathering.
                  Messages go to the organizers, and we reply by email.
                </p>
              </div>
              {/* No scroll reveal: a form is there to be used, not to arrive. */}
              <div className="col-span-12 lg:col-start-7 lg:col-span-6 lg:row-start-1 lg:row-span-2">
                {status.tone === "sent" ? (
                  <div className="contact-sent" role="status">
                    <h2 className="t-display-sm" ref={heading} tabIndex={-1}>
                      Thank you, {status.name}.
                    </h2>
                    <p className="t-body text-fg-2 mt-5 measure">
                      Your message is on its way to the organizers. We reply from {contact.email}, so
                      look for it there, and in your spam folder if it is slow to arrive.
                    </p>
                    <button className="btn btn-outline mt-8" type="button" onClick={() => setStatus({ tone: "idle" })}>
                      Write another message
                    </button>
                  </div>
                ) : (
                  <form onSubmit={submit} onInput={clearError} onChange={clearError} noValidate aria-describedby={`${id}-note`}>
                    <label className="field" htmlFor={`${id}-name`}>
                      <span className="t-label field-label">Your name</span>
                      <input
                        id={`${id}-name`}
                        className="field-input"
                        name="name"
                        autoComplete="name"
                        maxLength={contactLimits.name.max}
                        required
                        aria-required="true"
                        aria-invalid={errors.name ? "true" : undefined}
                        aria-describedby={describe("name")}
                      />
                      {fieldError("name")}
                    </label>

                    <label className="field" htmlFor={`${id}-email`}>
                      <span className="t-label field-label">Email, for our reply</span>
                      <input
                        id={`${id}-email`}
                        className="field-input"
                        name="email"
                        type="email"
                        inputMode="email"
                        autoComplete="email"
                        maxLength={254}
                        required
                        aria-required="true"
                        aria-invalid={errors.email ? "true" : undefined}
                        aria-describedby={describe("email")}
                      />
                      {fieldError("email")}
                    </label>

                    <label className="field" htmlFor={`${id}-topic`}>
                      <span className="t-label field-label">About</span>
                      <span className="select-wrap block">
                        <select
                          id={`${id}-topic`}
                          className="field-input"
                          name="topic"
                          defaultValue=""
                          required
                          aria-required="true"
                          aria-invalid={errors.topic ? "true" : undefined}
                          aria-describedby={describe("topic")}
                        >
                          <option value="" disabled>
                            Choose one
                          </option>
                          {TOPICS.map((t) => (
                            <option key={t} value={t}>
                              {t}
                            </option>
                          ))}
                        </select>
                        <ChevronDown size={18} aria-hidden="true" />
                      </span>
                      {fieldError("topic")}
                    </label>

                    <label className="field" htmlFor={`${id}-message`}>
                      <span className="t-label field-label">Message</span>
                      <textarea
                        id={`${id}-message`}
                        className="field-input field-textarea"
                        name="message"
                        rows={6}
                        maxLength={contactLimits.message.max}
                        required
                        aria-required="true"
                        aria-invalid={errors.message ? "true" : undefined}
                        aria-describedby={describe("message")}
                      />
                      {fieldError("message")}
                    </label>

                    {/* Left empty by people, who never see it; bots fill it in. */}
                    <div className="contact-trap" aria-hidden="true">
                      <label htmlFor={`${id}-website`}>Website</label>
                      <input id={`${id}-website`} name="website" tabIndex={-1} autoComplete="off" />
                    </div>

                    <div className="mt-10 flex flex-wrap items-center gap-x-6 gap-y-4">
                      <button
                        className="btn btn-light"
                        type="submit"
                        disabled={status.tone === "busy"}
                        aria-busy={status.tone === "busy"}
                      >
                        {status.tone === "busy" ? "Sending" : "Send message"}
                        <ArrowUpRight size={16} aria-hidden="true" />
                      </button>
                      <p className="t-small text-fg-2" id={`${id}-note`}>
                        We use your email only to reply to this message.
                      </p>
                    </div>
                    <p className="t-small form-status" role="status" aria-live="polite" data-tone={status.tone === "error" ? "error" : undefined}>
                      {status.tone === "error" ? status.message : ""}
                    </p>
                  </form>
                )}
              </div>
              <div className="col-span-12 lg:col-span-5 lg:row-start-2">
                <dl className="contact-channels" data-reveal>
                  <div>
                    <dt className="t-label text-accent">Email</dt>
                    <dd>
                      <a className="t-body link" href={`mailto:${contact.email}`}>
                        {contact.email.split("@")[0]}@<wbr />
                        {contact.email.split("@").slice(1).join("@")}
                      </a>
                    </dd>
                  </div>
                  {contact.phone ? (
                    <div>
                      <dt className="t-label text-accent">Phone</dt>
                      <dd>
                        <a className="t-body link" href={contact.phoneHref}>
                          {contact.phone}
                        </a>
                      </dd>
                    </div>
                  ) : null}
                  {whatsappGroup ? (
                    <div>
                      <dt className="t-label text-accent">Community chat</dt>
                      <dd>
                        <a className="t-body link" href={whatsappGroup} target="_blank" rel="noreferrer">
                          Join the WhatsApp group
                          <ArrowUpRight size={15} aria-hidden="true" />
                        </a>
                      </dd>
                    </div>
                  ) : null}
                  <div>
                    <dt className="t-label text-accent">Based in</dt>
                    <dd className="t-body">{contact.city}</dd>
                  </div>
                </dl>
              </div>
            </div>
          </div>
        </section>
      </main>
      <Footer />
      <WhatsAppButton />
    </div>
  );
}
