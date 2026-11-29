/**
 * Administration, Events: every event with its RSVP link and head counts.
 * New events start here; each one is managed on its own page.
 */

import { Plus } from "lucide-react";
import { Link, useNavigate } from "react-router";
import { eventDateShort, momentShort, todayIso } from "../../../lib/event-date";
import type { AdminEvent } from "@shared/types/events";
import { useMeta } from "../../lib/meta";
import { Card, Empty, Notice, PageHead, Status } from "../../ui/ui";
import { CopyLinkButton } from "./EventLink";
import { EMPTY_EVENT, EventForm } from "./EventForm";
import { createEventRequest, eventErrorText, rsvpUrl, useAdminEvents, useEventAction } from "./events-api";

export function rsvpState(event: AdminEvent): { tone: "accepted" | "expired"; label: string } {
  if (event.rsvpOpen) {
    return { tone: "accepted", label: event.rsvpClosesAt ? `RSVPs open until ${momentShort(event.rsvpClosesAt)}` : "RSVPs open" };
  }
  return { tone: "expired", label: "RSVPs closed" };
}

export function AdminEvents() {
  useMeta({ title: "Events" });
  const list = useAdminEvents();
  const today = todayIso();
  const upcoming = (list.data ?? []).filter((e) => e.date >= today).sort((a, b) => a.date.localeCompare(b.date));
  const past = (list.data ?? []).filter((e) => e.date < today);

  return (
    <>
      <PageHead
        kicker="Events"
        title="Events and RSVPs."
        lead="Each event gets a link anyone can open to say whether they are coming, with no account. Links stay open until you close them."
        actions={
          <Link to="/admin/events/new" className="btn btn-solid btn-sm">
            <Plus size={16} aria-hidden="true" />
            New event
          </Link>
        }
      />
      {list.isError ? (
        <div role="alert" className="mt-8">
          <Notice tone="warn">{eventErrorText(list.error)}</Notice>
        </div>
      ) : !list.data ? (
        <p className="mt-8 t-small text-fg-2">Loading events</p>
      ) : list.data.length === 0 ? (
        <Card className="mt-8">
          <Empty inline title="No events yet." action={<Link to="/admin/events/new" className="btn btn-outline btn-sm">Create the first one</Link>}>
            An event you create here shows on the homepage and gets its own RSVP link.
          </Empty>
        </Card>
      ) : (
        <>
          <EventGroup title="Upcoming" events={upcoming} empty="Nothing coming up." />
          {past.length ? <EventGroup title="Past" events={past} /> : null}
        </>
      )}
    </>
  );
}

function EventGroup({ title, events, empty }: { title: string; events: AdminEvent[]; empty?: string }) {
  return (
    <section className="mt-10" aria-labelledby={`events-${title}`}>
      <h2 id={`events-${title}`} className="pn-events-group-title">
        {title}
      </h2>
      {events.length === 0 ? (
        <p className="mt-3 t-small text-fg-2">{empty}</p>
      ) : (
        <ul className="pn-event-admin-list mt-4">
          {events.map((event) => (
            <li key={event.id}>
              <EventRow event={event} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function EventRow({ event }: { event: AdminEvent }) {
  const state = rsvpState(event);
  return (
    <Card as="article" className="pn-event-admin-card">
      <div className="pn-event-admin-main">
        <div className="min-w-0">
          <h3 className="pn-event-admin-title">
            <Link to={`/admin/events/${event.id}`}>{event.title}</Link>
          </h3>
          <p className="t-small text-fg-2">
            {eventDateShort(event.date)}
            {event.time ? ` · ${event.time}` : ""} · {event.location}
          </p>
          <div className="pn-event-admin-tags">
            <Status tone={state.tone} label={state.label} pill />
            {!event.published ? <Status tone="off" label="Not on the homepage" pill /> : null}
          </div>
        </div>
        <dl className="pn-event-counts" aria-label="Answers so far">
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
      </div>
      <div className="pn-event-admin-actions">
        <CopyLinkButton url={rsvpUrl(event.rsvpSlug)} label={`the RSVP link for ${event.title}`} />
        <Link to={`/admin/events/${event.id}`} className="btn btn-outline btn-sm">
          Manage<span className="sr-only"> {event.title}</span>
        </Link>
      </div>
    </Card>
  );
}

/** `/admin/events/new`. */
export function NewEvent() {
  useMeta({ title: "New event" });
  const navigate = useNavigate();
  const create = useEventAction(createEventRequest);
  return (
    <>
      <PageHead kicker="Events" title="A new event." lead="You get its RSVP link as soon as it is saved." />
      <Card className="mt-8 pn-event-form-card">
        <EventForm
          initial={EMPTY_EVENT}
          submitLabel="Create event"
          pending={create.isPending}
          error={create.isError ? eventErrorText(create.error) : null}
          onCancel={() => navigate("/admin/events")}
          onSubmit={(input) =>
            create.mutate(input, {
              onSuccess: (answer) => navigate(answer.event ? `/admin/events/${answer.event.id}?created=1` : "/admin/events"),
            })
          }
        />
      </Card>
    </>
  );
}
