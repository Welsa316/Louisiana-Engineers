/**
 * The public RSVP page, /rsvp/<slug>: an event and three answers, going,
 * maybe or not going, with a name, an email and how many guests. No
 * account and no network app: this page is its own small chunk and talks
 * to /api/events/rsvp/<slug> only.
 *
 * The answer is remembered in this browser, so a second visit shows it and
 * offers to change it. Answering again with the same email replaces the
 * earlier answer on the server.
 */

import { CalendarDays, Check, Clock, MapPin, Minus, Plus } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { rsvpSchema } from "@shared/schemas/events";
import { MAX_RSVP_GUESTS, type RsvpCounts, type RsvpEvent, type RsvpResponse, type RsvpSubmitted } from "@shared/types/events";
import { LogoLetters, LogoMark } from "../components/Logo";
import { eventDateLong } from "../lib/event-date";
import "./rsvp.css";

const CHOICES: { id: RsvpResponse; label: string }[] = [
  { id: "going", label: "Going" },
  { id: "maybe", label: "Maybe" },
  { id: "not_going", label: "Can't go" },
];

interface Saved {
  name: string;
  email: string;
  response: RsvpResponse;
  guests: number;
  /** Returned by the first answer; changing the answer needs it. */
  editToken?: string;
}

const storageKey = (slug: string) => `mest-rsvp-${slug}`;

function readSaved(slug: string): Saved | null {
  try {
    const raw = window.localStorage.getItem(storageKey(slug));
    if (!raw) return null;
    const value = JSON.parse(raw) as Saved;
    return value && typeof value.name === "string" && typeof value.email === "string" ? value : null;
  } catch {
    return null;
  }
}

function writeSaved(slug: string, value: Saved): void {
  try {
    window.localStorage.setItem(storageKey(slug), JSON.stringify(value));
  } catch {
    // Private windows and blocked storage: the answer is still on the server.
  }
}

/** The link part of /rsvp/<link>; a malformed escape reads as an unknown link, not a crash. */
function slugFromPath(pathname: string): string {
  const raw = pathname.replace(/^\/rsvp\//, "").replace(/\/+$/, "");
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
}

type Load = { state: "loading" } | { state: "missing" } | { state: "failed" } | { state: "ready"; event: RsvpEvent };

export default function RsvpPage() {
  const slug = slugFromPath(window.location.pathname);
  const [load, setLoad] = useState<Load>({ state: "loading" });

  useEffect(() => {
    let live = true;
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(slug)) {
      setLoad({ state: "missing" });
      return;
    }
    fetch(`/api/events/rsvp/${encodeURIComponent(slug)}`, { headers: { Accept: "application/json" } })
      .then(async (res) => {
        if (!live) return;
        if (res.status === 404) return setLoad({ state: "missing" });
        if (!res.ok) return setLoad({ state: "failed" });
        const { event } = (await res.json()) as { event: RsvpEvent };
        setLoad({ state: "ready", event });
      })
      .catch(() => live && setLoad({ state: "failed" }));
    return () => {
      live = false;
    };
  }, [slug]);

  useEffect(() => {
    document.title =
      load.state === "ready" ? `${load.event.title} · RSVP · MEST` : load.state === "missing" ? "RSVP link not found · MEST" : "RSVP · MEST";
  }, [load]);

  return (
    <div className="rsvp">
      <header className="rsvp-top">
        <a href="/" className="wordmark" aria-label="MEST, Muslim Engineers in Science & Tech: home">
          <LogoMark className="wordmark-mark" />
          <LogoLetters className="wordmark-letters" />
        </a>
      </header>
      <main className="rsvp-shell" id="main">
        {load.state === "loading" ? (
          <p className="rsvp-status t-small" role="status">
            Loading the event
          </p>
        ) : load.state === "missing" ? (
          <Message title="This RSVP link doesn't work.">
            It may have been replaced with a new one. Ask whoever sent it for the current link, or see what's coming up on{" "}
            <a href="/#events">the MEST homepage</a>.
          </Message>
        ) : load.state === "failed" ? (
          <Message title="The event could not be loaded.">Check your connection and reload the page.</Message>
        ) : (
          <Event event={load.event} slug={slug} onCounts={(counts) => setLoad({ state: "ready", event: { ...load.event, counts } })} onClosed={() => setLoad({ state: "ready", event: { ...load.event, rsvpOpen: false } })} />
        )}
      </main>
    </div>
  );
}

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rsvp-message">
      <h1 className="t-display-sm">{title}</h1>
      <p className="t-body text-fg-2 mt-4">{children}</p>
    </section>
  );
}

function mapsUrl(place: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`;
}

function countLine(counts: RsvpCounts): string | null {
  const parts = [];
  if (counts.going) parts.push(`${counts.going} going`);
  if (counts.maybe) parts.push(`${counts.maybe} maybe`);
  return parts.length ? parts.join(" · ") : null;
}

function Event({
  event,
  slug,
  onCounts,
  onClosed,
}: {
  event: RsvpEvent;
  slug: string;
  onCounts: (counts: RsvpCounts) => void;
  onClosed: () => void;
}) {
  const counts = countLine(event.counts);
  return (
    <div className="rsvp-layout">
      <article className="rsvp-event">
        {event.imageVersion ? (
          <div className="rsvp-image">
            <img src={`/api/events/${event.id}/image?v=${event.imageVersion}`} alt="" decoding="async" />
          </div>
        ) : null}
        <p className="t-label rsvp-kicker">{event.format || "MEST event"}</p>
        <h1 className="t-display-md rsvp-title">{event.title}</h1>
        <ul className="rsvp-facts">
          <li>
            <CalendarDays size={18} aria-hidden="true" />
            <span>
              <span className="sr-only">Date: </span>
              <time dateTime={event.date}>{eventDateLong(event.date)}</time>
            </span>
          </li>
          {event.time ? (
            <li>
              <Clock size={18} aria-hidden="true" />
              <span>
                <span className="sr-only">Time: </span>
                {event.time}
              </span>
            </li>
          ) : null}
          <li>
            <MapPin size={18} aria-hidden="true" />
            <span>
              <span className="sr-only">Place: </span>
              <a href={mapsUrl(event.location)} target="_blank" rel="noreferrer">
                {event.location}
                <span className="sr-only"> (opens a map)</span>
              </a>
            </span>
          </li>
        </ul>
      </article>

      <section className="rsvp-card" aria-labelledby="rsvp-heading">
        {event.rsvpOpen ? (
          <Answer slug={slug} counts={counts} onCounts={onCounts} onClosed={onClosed} />
        ) : (
          <>
            <h2 id="rsvp-heading" className="t-heading">
              RSVPs are closed.
            </h2>
            <p className="t-small text-fg-2 mt-3">This event is no longer taking answers.</p>
            {counts ? <p className="rsvp-count mt-5">{counts}</p> : null}
          </>
        )}
      </section>

      {/* After the answer on a phone, so the buttons come first; beside it on a wide screen. */}
      {event.description ? <p className="t-body rsvp-about">{event.description}</p> : null}
    </div>
  );
}

function confirmation(saved: Saved): string {
  if (saved.response === "going") {
    return saved.guests ? `You're going, with ${saved.guests} ${saved.guests === 1 ? "guest" : "guests"}.` : "You're going.";
  }
  if (saved.response === "maybe") return "You're a maybe.";
  return "You can't make it.";
}

function Answer({
  slug,
  counts,
  onCounts,
  onClosed,
}: {
  slug: string;
  counts: string | null;
  onCounts: (counts: RsvpCounts) => void;
  onClosed: () => void;
}) {
  const [saved, setSaved] = useState<Saved | null>(() => readSaved(slug));
  const [editing, setEditing] = useState(saved === null);
  const [response, setResponse] = useState<RsvpResponse | null>(saved?.response ?? null);
  const [name, setName] = useState(saved?.name ?? "");
  const [email, setEmail] = useState(saved?.email ?? "");
  const [guests, setGuests] = useState(saved?.guests ?? 0);
  const [errors, setErrors] = useState<{ name?: string; email?: string; response?: string; form?: string }>({});
  const [sending, setSending] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const firstChoiceRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);
  const ids = { name: useId(), email: useId(), guests: useId(), nameErr: useId(), emailErr: useId(), respErr: useId() };

  const choose = (choice: RsvpResponse) => {
    setResponse(choice);
    setErrors((e) => ({ ...e, response: undefined }));
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const parsed = rsvpSchema.safeParse({
      name,
      email,
      response: response ?? undefined,
      guests: response === "not_going" ? 0 : guests,
      // Only the browser that first answered holds the token for this answer.
      editToken: saved?.editToken && saved.email.toLowerCase() === email.trim().toLowerCase() ? saved.editToken : undefined,
    });
    if (!parsed.success) {
      const next: typeof errors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (key === "name" && !next.name) next.name = "Add your name.";
        if (key === "email" && !next.email) next.email = "Use a valid email address.";
        if (key === "response") next.response = "Choose going, maybe or can't go.";
      }
      setErrors(next);
      if (next.response) firstChoiceRef.current?.focus();
      else if (next.name) nameRef.current?.focus();
      else if (next.email) document.getElementById(ids.email)?.focus();
      return;
    }
    setErrors({});
    setSending(true);
    try {
      const res = await fetch(`/api/events/rsvp/${encodeURIComponent(slug)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<RsvpSubmitted> & { code?: string };
      if (res.ok && body.counts && body.editToken) {
        const value: Saved = {
          name: parsed.data.name,
          email: parsed.data.email,
          response: parsed.data.response,
          guests: parsed.data.response === "not_going" ? 0 : parsed.data.guests,
          editToken: body.editToken,
        };
        writeSaved(slug, value);
        setSaved(value);
        setEditing(false);
        onCounts(body.counts);
        window.requestAnimationFrame(() => doneRef.current?.focus());
      } else if (body.code === "rsvp_closed") {
        onClosed();
      } else if (body.code === "already_answered") {
        setErrors({
          form: "This email has already answered. To change that answer, use the browser you first answered from, or email admin@mestnola.com.",
        });
      } else if (body.code === "rate_limited") {
        setErrors({ form: "Too many answers have come from your network in the last hour. Try again later." });
      } else if (body.code === "validation") {
        setErrors({ form: "Check your name and email, then send it again." });
      } else {
        setErrors({ form: "Your answer could not be sent. Try again in a moment." });
      }
    } catch {
      setErrors({ form: "Your answer could not be sent. Check your connection and try again." });
    } finally {
      setSending(false);
    }
  };

  if (saved && !editing) {
    return (
      <div className="rsvp-done">
        <span className="rsvp-done-mark" aria-hidden="true">
          <Check size={22} />
        </span>
        <h2 id="rsvp-heading" className="t-heading" tabIndex={-1} ref={doneRef}>
          {confirmation(saved)}
        </h2>
        <p className="t-small text-fg-2 mt-2">
          {saved.response === "not_going" ? "Thanks for letting us know." : `Thanks, ${saved.name.split(" ")[0]}. See you there.`}
        </p>
        {counts ? <p className="rsvp-count mt-5">{counts}</p> : null}
        <button type="button" className="btn btn-outline rsvp-change" onClick={() => setEditing(true)}>
          Change my answer
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate>
      <h2 id="rsvp-heading" className="t-heading">
        Are you going?
      </h2>
      {counts ? <p className="rsvp-count mt-2">{counts}</p> : null}
      {saved ? <p className="t-small text-fg-2 mt-2">Sending again replaces your earlier answer.</p> : null}

      <fieldset className="rsvp-choices mt-6" aria-describedby={errors.response ? ids.respErr : undefined}>
        <legend className="sr-only">Your answer</legend>
        {CHOICES.map((choice, index) => (
          <label key={choice.id} className="rsvp-choice" data-checked={response === choice.id}>
            <input
              ref={index === 0 ? firstChoiceRef : undefined}
              type="radio"
              name="response"
              value={choice.id}
              className="sr-only"
              checked={response === choice.id}
              onChange={() => choose(choice.id)}
            />
            {choice.label}
          </label>
        ))}
      </fieldset>
      {errors.response ? (
        <p className="field-error t-small" id={ids.respErr} role="alert">
          {errors.response}
        </p>
      ) : (
        <span id={ids.respErr} hidden />
      )}

      <div className="rsvp-fields mt-6">
        <div>
          <label className="field-label t-small" htmlFor={ids.name}>
            Name
          </label>
          <input
            ref={nameRef}
            id={ids.name}
            className="field-input"
            autoComplete="name"
            maxLength={80}
            value={name}
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={errors.name ? ids.nameErr : undefined}
            onChange={(e) => {
              setName(e.target.value);
              if (errors.name) setErrors((x) => ({ ...x, name: undefined }));
            }}
          />
          {errors.name ? (
            <p className="field-error t-small" id={ids.nameErr}>
              {errors.name}
            </p>
          ) : null}
        </div>
        <div>
          <label className="field-label t-small" htmlFor={ids.email}>
            Email
          </label>
          <input
            id={ids.email}
            className="field-input"
            type="email"
            inputMode="email"
            autoComplete="email"
            maxLength={254}
            value={email}
            aria-invalid={errors.email ? true : undefined}
            aria-describedby={errors.email ? ids.emailErr : `${ids.emailErr}-hint`}
            onChange={(e) => {
              setEmail(e.target.value);
              if (errors.email) setErrors((x) => ({ ...x, email: undefined }));
            }}
          />
          {errors.email ? (
            <p className="field-error t-small" id={ids.emailErr}>
              {errors.email}
            </p>
          ) : (
            <p className="t-small text-fg-2 rsvp-hint" id={`${ids.emailErr}-hint`}>
              Only the organizers see it. Use the same one to change your answer later.
            </p>
          )}
        </div>
        {response !== "not_going" ? (
          <div className="rsvp-guests">
            <span className="field-label t-small" id={ids.guests}>
              Bringing anyone?
            </span>
            <div className="rsvp-stepper" role="group" aria-labelledby={ids.guests}>
              <button
                type="button"
                className="rsvp-step"
                aria-label="One guest fewer"
                // aria-disabled, not disabled: a disabled button drops keyboard focus at the limit.
                aria-disabled={guests <= 0}
                onClick={() => setGuests((g) => Math.max(0, g - 1))}
              >
                <Minus size={18} aria-hidden="true" />
              </button>
              <output className="rsvp-guest-count" aria-live="polite">
                {guests === 0 ? "Just me" : `${guests} ${guests === 1 ? "guest" : "guests"}`}
              </output>
              <button
                type="button"
                className="rsvp-step"
                aria-label="One guest more"
                aria-disabled={guests >= MAX_RSVP_GUESTS}
                onClick={() => setGuests((g) => Math.min(MAX_RSVP_GUESTS, g + 1))}
              >
                <Plus size={18} aria-hidden="true" />
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {errors.form ? (
        <p className="field-error t-small mt-5" role="alert">
          {errors.form}
        </p>
      ) : null}

      <div className="rsvp-actions mt-8">
        <button type="submit" className="btn btn-solid rsvp-submit" disabled={sending}>
          {sending ? "Sending" : "Send RSVP"}
        </button>
        {saved ? (
          <button type="button" className="btn btn-outline" onClick={() => setEditing(false)}>
            Keep my answer
          </button>
        ) : null}
      </div>
    </form>
  );
}
