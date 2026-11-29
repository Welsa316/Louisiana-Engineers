/**
 * One event in Administration, Events: its RSVP link (copy it, turn it on
 * or off, set when it stops, replace it), who has answered, its image, its
 * details, and deleting it.
 */

import { ArrowLeft, Download, ExternalLink, ImagePlus, Trash2 } from "lucide-react";
import { useId, useState, type ChangeEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { eventImageLimits, type AdminEvent, type AdminRsvp } from "@shared/types/events";
import { eventDateLong, momentShort } from "../../../lib/event-date";
import { PhotoResizeError, resizePhoto } from "../../lib/photo-resize";
import { useMeta } from "../../lib/meta";
import { NotFoundPage } from "../../app/shells";
import { Card, Empty, Field, Input, Modal, Notice, PageHead, Status, SwitchRow, Toast, fmtDate, plural } from "../../ui/ui";
import { rsvpState } from "./AdminEvents";
import "../../ui/calendar.css";
import { CopyLinkButton } from "./EventLink";
import { EventForm } from "./EventForm";
import {
  RESPONSE_LABEL,
  eventErrorText,
  rsvpSwitchRequest,
  rsvpUrl,
  updateEventRequest,
  useAdminEvents,
  useEventAction,
  useEventRsvps,
} from "./events-api";

/** An ISO moment as a `datetime-local` value in the viewer's time zone. */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function AdminEventDetail() {
  const { eventId } = useParams();
  const list = useAdminEvents();
  const event = list.data?.find((e) => e.id === eventId);
  useMeta({ title: event ? event.title : "Event" });

  if (list.isError) {
    return (
      <div role="alert">
        <Notice tone="warn">{eventErrorText(list.error)}</Notice>
      </div>
    );
  }
  if (!list.data) return <p className="t-small text-fg-2">Loading the event</p>;
  if (!event) return <NotFoundPage inApp />;
  return <EventManager key={event.id} event={event} />;
}

function EventManager({ event }: { event: AdminEvent }) {
  const [params, setParams] = useSearchParams();
  const created = params.get("created") === "1";
  const [flash, setFlash] = useState<string | null>(created ? "Event created. Copy its link below and share it." : null);
  const say = (text: string) => {
    if (created) setParams({}, { replace: true });
    setFlash(text);
  };

  return (
    <>
      <Link to="/admin/events" className="pn-back-link t-small">
        <ArrowLeft size={16} aria-hidden="true" />
        All events
      </Link>
      <PageHead
        kicker="Event"
        title={event.title}
        lead={`${eventDateLong(event.date)}${event.time ? `, ${event.time}` : ""}. ${event.location}.`}
      />
      {flash ? (
        <div className="mt-6">
          <Toast text={flash} />
        </div>
      ) : null}
      <div className="pn-event-manage mt-8">
        <div className="pn-event-manage-main">
          <RsvpLinkCard event={event} onDone={say} />
          <AnswersCard event={event} onDone={say} />
        </div>
        <div className="pn-event-manage-side">
          <ImageCard event={event} onDone={say} />
          <DetailsCard event={event} onDone={say} />
          <DeleteCard event={event} />
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------- the link */

function RsvpLinkCard({ event, onDone }: { event: AdminEvent; onDone: (text: string) => void }) {
  const url = rsvpUrl(event.rsvpSlug);
  const state = rsvpState(event);
  const toggle = useEventAction(rsvpSwitchRequest);
  const reset = useEventAction((id: string) => ({ path: `/admin/events/${id}/link`, method: "POST" }));
  const [closesAt, setClosesAt] = useState(toLocalInput(event.rsvpClosesAt));
  const [confirmReset, setConfirmReset] = useState(false);
  const closeHint = useId();

  const save = (enabled: boolean, closes: string | null, message: string) =>
    toggle.mutate({ id: event.id, input: { enabled, closesAt: closes } }, { onSuccess: () => onDone(message) });

  const saveClose = () => {
    if (!closesAt) {
      save(event.rsvpEnabled, null, "The link has no closing time. It stays open until you turn it off.");
      return;
    }
    const when = new Date(closesAt);
    if (Number.isNaN(when.getTime())) return;
    save(event.rsvpEnabled, when.toISOString(), `The link stops taking answers ${momentShort(when.toISOString())}.`);
  };

  const error = toggle.isError ? toggle.error : reset.isError ? reset.error : null;
  return (
    <Card title="RSVP link" aside={<Status tone={state.tone} label={state.label} pill />}>
      <p className="t-small text-fg-2">
        Anyone with this link can see the event and answer going, maybe or not going. They give a name and email, no account.
      </p>
      <div className="pn-event-link mt-4">
        <Field label="Link to share">
          {(id) => (
            <Input
              id={id}
              type="text"
              readOnly
              value={url}
              spellCheck={false}
              className="field-input pn-calendar-url"
              onFocus={(e) => e.currentTarget.select()}
            />
          )}
        </Field>
        <div className="pn-event-link-actions">
          <CopyLinkButton url={url} label={`for ${event.title}`} solid />
          <a className="btn btn-outline btn-sm" href={url} target="_blank" rel="noreferrer">
            <ExternalLink size={16} aria-hidden="true" />
            Open<span className="sr-only"> the RSVP page in a new tab</span>
          </a>
        </div>
      </div>

      <div className="mt-6">
        <SwitchRow
          title="Taking RSVPs"
          note={
            event.rsvpEnabled
              ? "On. Turn off to close the link now; the page then says RSVPs are closed."
              : "Off. The page says RSVPs are closed. Turn on to reopen it."
          }
          checked={event.rsvpEnabled}
          onChange={(on) => save(on, event.rsvpClosesAt, on ? "RSVPs are open again." : "RSVPs are closed. The link still shows the event.")}
        />
      </div>

      <div className="pn-event-close mt-5">
        <Field
          label="Stop taking answers at"
          optional
          hint={<span id={closeHint}>Leave empty and the link never closes by itself. The event date passing does not close it.</span>}
        >
          {(id) => (
            <Input
              id={id}
              type="datetime-local"
              value={closesAt}
              aria-describedby={closeHint}
              onChange={(e) => setClosesAt(e.target.value)}
            />
          )}
        </Field>
        <div className="pn-event-link-actions">
          <button type="button" className="btn btn-outline btn-sm" disabled={toggle.isPending} onClick={saveClose}>
            Save time
          </button>
          {event.rsvpClosesAt ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={toggle.isPending}
              onClick={() => {
                setClosesAt("");
                save(event.rsvpEnabled, null, "The closing time is cleared. The link stays open until you turn it off.");
              }}
            >
              Clear
            </button>
          ) : null}
        </div>
      </div>

      <div className="pn-event-reset mt-6">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmReset(true)}>
          Make a new link
        </button>
        <span className="t-small text-fg-2">If the link went somewhere it should not have.</span>
      </div>

      {error ? (
        <div role="alert" className="mt-4">
          <Notice tone="warn">{eventErrorText(error)}</Notice>
        </div>
      ) : null}

      <Modal
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        title="Make a new link?"
        footer={
          <>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmReset(false)}>
              Keep this link
            </button>
            <button
              type="button"
              className="btn btn-solid btn-sm"
              disabled={reset.isPending}
              onClick={() =>
                reset.mutate(event.id, {
                  onSuccess: () => {
                    setConfirmReset(false);
                    onDone("A new link is ready. The old one no longer works.");
                  },
                })
              }
            >
              Make a new link
            </button>
          </>
        }
      >
        <p className="t-body">The current link stops working straight away. The answers you already have are kept.</p>
      </Modal>
    </Card>
  );
}

/* ------------------------------------------------------------- answers */

function AnswersCard({ event, onDone }: { event: AdminEvent; onDone: (text: string) => void }) {
  const rsvps = useEventRsvps(event.id);
  const remove = useEventAction((id: string) => ({ path: `/admin/events/rsvps/${id}`, method: "DELETE" }));
  const [removing, setRemoving] = useState<AdminRsvp | null>(null);
  const items = rsvps.data ?? [];
  const guests = items.reduce((n, r) => n + r.guests, 0);

  return (
    <Card
      title="Answers"
      className="mt-6"
      aside={
        items.length ? (
          <a className="btn btn-ghost btn-sm" href={`/api/admin/events/${event.id}/rsvps.csv`} download={`${event.title} RSVPs.csv`}>
            <Download size={16} aria-hidden="true" />
            Download CSV
          </a>
        ) : undefined
      }
    >
      <dl className="pn-event-counts pn-event-counts-wide">
        <div>
          <dt>Going</dt>
          <dd>{event.counts.going}</dd>
        </div>
        <div>
          <dt>Maybe</dt>
          <dd>{event.counts.maybe}</dd>
        </div>
        <div>
          <dt>Not going</dt>
          <dd>{event.counts.notGoing}</dd>
        </div>
      </dl>
      <p className="t-small text-fg-2 mt-2">
        Going and maybe count guests too{guests ? `: ${plural(guests, "guest")} so far` : ""}.
      </p>

      {rsvps.isError ? (
        <div role="alert" className="mt-4">
          <Notice tone="warn">{eventErrorText(rsvps.error)}</Notice>
        </div>
      ) : !rsvps.data ? (
        <p className="mt-4 t-small text-fg-2">Loading answers</p>
      ) : items.length === 0 ? (
        <div className="mt-4">
          <Empty inline title="No answers yet.">Share the link and answers appear here as they come in.</Empty>
        </div>
      ) : (
        <div className="pn-table-wrap mt-4">
          <table className="pn-table pn-event-answers">
            <caption className="sr-only">Answers for {event.title}</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Answer</th>
                <th scope="col">Guests</th>
                <th scope="col">Answered</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id}>
                  <td>
                    <strong className="block">{r.name}</strong>
                    <span className="t-small text-fg-2 pn-event-email">{r.email}</span>
                  </td>
                  <td>
                    <Status tone={r.response === "going" ? "accepted" : r.response === "maybe" ? "pending" : "expired"} label={RESPONSE_LABEL[r.response]} />
                  </td>
                  <td className="tabular-nums">{r.guests || "None"}</td>
                  <td className="t-small text-fg-2">
                    <time dateTime={r.updatedAt}>{fmtDate(r.updatedAt)}</time>
                  </td>
                  <td>
                    <button type="button" className="pn-icon-btn" onClick={() => setRemoving(r)}>
                      <Trash2 size={16} aria-hidden="true" />
                      <span className="sr-only">Remove the answer from {r.name}</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="Remove this answer?"
        footer={
          <>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRemoving(null)}>
              Keep it
            </button>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={remove.isPending}
              onClick={() =>
                removing &&
                remove.mutate(removing.id, {
                  onSuccess: () => {
                    onDone(`${removing.name}'s answer is removed.`);
                    setRemoving(null);
                  },
                })
              }
            >
              Remove
            </button>
          </>
        }
      >
        <p className="t-body">
          {removing?.name}'s answer comes off the list and the counts. They can answer again with the link.
        </p>
        {remove.isError ? (
          <div role="alert" className="mt-4">
            <Notice tone="warn">{eventErrorText(remove.error)}</Notice>
          </div>
        ) : null}
      </Modal>
    </Card>
  );
}

/* ------------------------------------------------------------- image */

function ImageCard({ event, onDone }: { event: AdminEvent; onDone: (text: string) => void }) {
  const upload = useEventAction((form: FormData) => ({ path: `/admin/events/${event.id}/image`, method: "PUT", body: form }));
  const remove = useEventAction(() => ({ path: `/admin/events/${event.id}/image`, method: "DELETE" }));
  const [problem, setProblem] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const inputId = useId();

  const choose = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setProblem(null);
    setWorking(true);
    try {
      const blob = await resizePhoto(file, eventImageLimits.maxEdge, eventImageLimits.maxBytes);
      const form = new FormData();
      form.set("image", new File([blob], "event.jpg", { type: "image/jpeg" }));
      upload.mutate(form, { onSuccess: () => onDone("Image saved."), onSettled: () => setWorking(false) });
    } catch (error) {
      setWorking(false);
      setProblem(
        error instanceof PhotoResizeError && error.reason === "too_big"
          ? "That file is over 25 MB. Choose a smaller one."
          : "That file could not be read as an image. Try a JPEG or PNG.",
      );
    }
  };

  const error = problem ?? (upload.isError ? eventErrorText(upload.error) : remove.isError ? eventErrorText(remove.error) : null);
  return (
    <Card title="Image">
      {event.imageVersion ? (
        <img
          className="pn-event-image"
          src={`/api/events/${event.id}/image?v=${event.imageVersion}`}
          alt=""
          loading="lazy"
          decoding="async"
        />
      ) : (
        <p className="t-small text-fg-2">Optional. Shown at the top of the RSVP page and in link previews.</p>
      )}
      <div className="pn-event-link-actions mt-4">
        <label htmlFor={inputId} className="btn btn-outline btn-sm" aria-disabled={working || upload.isPending}>
          <ImagePlus size={16} aria-hidden="true" />
          {working || upload.isPending ? "Uploading" : event.imageVersion ? "Replace image" : "Add an image"}
        </label>
        <input id={inputId} type="file" accept="image/*" className="sr-only" disabled={working || upload.isPending} onChange={choose} />
        {event.imageVersion ? (
          <button type="button" className="btn btn-ghost btn-sm" disabled={remove.isPending} onClick={() => remove.mutate(undefined, { onSuccess: () => onDone("Image removed.") })}>
            Remove
          </button>
        ) : null}
      </div>
      {error ? (
        <div role="alert" className="mt-4">
          <Notice tone="warn">{error}</Notice>
        </div>
      ) : null}
    </Card>
  );
}

/* ------------------------------------------------------------- details */

function DetailsCard({ event, onDone }: { event: AdminEvent; onDone: (text: string) => void }) {
  const save = useEventAction(updateEventRequest);
  return (
    <Card title="Details" className="mt-6">
      <EventForm
        initial={{
          title: event.title,
          date: event.date,
          time: event.time,
          location: event.location,
          format: event.format,
          description: event.description,
          published: event.published,
        }}
        submitLabel="Save details"
        pending={save.isPending}
        error={save.isError ? eventErrorText(save.error) : null}
        onSubmit={(input) => save.mutate({ id: event.id, input }, { onSuccess: () => onDone("Details saved.") })}
      />
    </Card>
  );
}

function DeleteCard({ event }: { event: AdminEvent }) {
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const remove = useEventAction(() => ({ path: `/admin/events/${event.id}`, method: "DELETE" }));
  const answers = event.counts.going + event.counts.maybe + event.counts.notGoing;
  return (
    <div className="mt-6">
      <button type="button" className="btn btn-ghost btn-sm pn-danger-text" onClick={() => setConfirming(true)}>
        <Trash2 size={16} aria-hidden="true" />
        Delete this event
      </button>
      <Modal
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Delete this event?"
        footer={
          <>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirming(false)}>
              Keep it
            </button>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={remove.isPending}
              onClick={() => remove.mutate(undefined, { onSuccess: () => navigate("/admin/events") })}
            >
              Delete event
            </button>
          </>
        }
      >
        <p className="t-body">
          {event.title} comes off the homepage, its link stops working, and {answers ? "every answer to it is deleted" : "it is gone for good"}.
          This cannot be undone. To keep the record, turn RSVPs off instead.
        </p>
        {remove.isError ? (
          <div role="alert" className="mt-4">
            <Notice tone="warn">{eventErrorText(remove.error)}</Notice>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
