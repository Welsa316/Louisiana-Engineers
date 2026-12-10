import { useEffect, useId, useState } from "react";
import { ArrowUpRight, Plus } from "lucide-react";
import type { PublicEvent } from "@shared/types/events";
import { eventFormats } from "../content/site";
import { eventDayMonth, todayIso } from "../lib/event-date";

/** Past events shown under the upcoming ones, most recent first. */
const PAST_SHOWN = 3;

/**
 * The events administrators publish in Administration, Events, read from
 * the API. While they load, or if the API cannot be reached, the section
 * shows the plan's empty state rather than nothing.
 */
function usePublishedEvents(): PublicEvent[] | null {
  const [events, setEvents] = useState<PublicEvent[] | null>(null);
  useEffect(() => {
    let live = true;
    fetch("/api/events", { headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? (res.json() as Promise<{ items: PublicEvent[] }>) : { items: [] }))
      .then((body) => live && setEvents(body.items))
      .catch(() => live && setEvents([]));
    return () => {
      live = false;
    };
  }, []);
  return events;
}

/** 02 Events: upcoming gatherings with their RSVP links, then the most recent past ones. */
export function Events() {
  const events = usePublishedEvents();
  // An event counts as upcoming through its own day.
  const today = todayIso();
  const upcoming = (events ?? []).filter((e) => e.date >= today).sort((a, b) => a.date.localeCompare(b.date));
  const past = (events ?? [])
    .filter((e) => e.date < today)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, PAST_SHOWN);

  return (
    <section className="section band-panel" id="events" aria-labelledby="events-title">
      <div className="shell">
        <div className="section-head" data-reveal>
          <span className="num">02</span>
          <h2 className="t-label" id="events-title">
            Events
          </h2>
        </div>

        <div className="grid-12 mt-14 md:mt-20 gap-y-10">
          <p className="t-display-md col-span-12 md:col-span-8" data-split>
            Connect beyond the screen through conversations, technical
            learning, professional networking, and community gatherings.
          </p>
          <div className="col-span-12 md:col-start-10 md:col-span-3 md:pt-3" data-reveal>
            <h3 className="t-label text-accent">Formats</h3>
            <ul className="audience-list mt-5">
              {eventFormats.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </div>
        </div>

        {/* One wrapper that exists from the first render, so the page's scroll
            reveal registers it; the rows inside arrive later from the API. */}
        <div className="mt-14 md:mt-20" data-reveal>
          {upcoming.length === 0 ? (
            <div className="events-empty">
              <p className="t-heading">{events === null ? "Loading events." : "Upcoming events will appear here."}</p>
              <a className="link" href="#get-involved">
                Get involved
                <ArrowUpRight size={15} aria-hidden="true" />
              </a>
            </div>
          ) : (
            <EventList events={upcoming} />
          )}

          {past.length > 0 ? (
            <div className="mt-14 md:mt-20">
              <h3 className="t-label text-fg-2">Past events</h3>
              <EventList events={past} className="mt-6" />
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function EventList({ events, className = "" }: { events: PublicEvent[]; className?: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const baseId = useId();
  return (
    <ul className={`event-list ${className}`.trim()}>
      {events.map((event) => {
        const isOpen = open === event.id;
        const panelId = `${baseId}-panel-${event.id}`;
        const buttonId = `${baseId}-button-${event.id}`;
        const { day, month } = eventDayMonth(event.date);
        const detail = [event.format, event.time].filter(Boolean).join(" · ");
        return (
          <li className="event" key={event.id}>
            <div className="event-head">
              <button
                id={buttonId}
                className="event-row"
                aria-expanded={isOpen}
                aria-controls={panelId}
                onClick={() => setOpen(isOpen ? null : event.id)}
              >
                <time className="event-date" dateTime={event.date}>
                  <span className="event-day">{day}</span>
                  <span className="event-month">{month}</span>
                </time>
                <span className="min-w-0">
                  <span className="event-title">
                    <span className="t-heading">{event.title}</span>
                  </span>
                  <span className="t-small event-format block">
                    {detail}
                    <span className="md:hidden">
                      {detail ? " · " : ""}
                      {event.location}
                    </span>
                  </span>
                </span>
                <span className="t-small event-location">{event.location}</span>
                <span className="event-icon" aria-hidden="true">
                  <Plus size={18} />
                </span>
              </button>
              {event.rsvpSlug ? (
                <a className="link event-register" href={`/rsvp/${event.rsvpSlug}`}>
                  RSVP
                  <ArrowUpRight size={15} aria-hidden="true" />
                  <span className="sr-only"> for {event.title}</span>
                </a>
              ) : (
                <span className="tag event-register event-closed">Closed</span>
              )}
            </div>
            <div
              id={panelId}
              role="region"
              aria-labelledby={buttonId}
              className="event-panel"
              data-open={isOpen}
              hidden={!isOpen}
            >
              <div>
                <div className="event-panel-inner">
                  <span aria-hidden="true" />
                  <div>
                    {event.description ? (
                      <p className="t-body measure-wide text-fg event-description">{event.description}</p>
                    ) : null}
                    <p className="t-small text-fg-2 mt-4">
                      {event.rsvpSlug ? (
                        <a className="link" href={`/rsvp/${event.rsvpSlug}`}>
                          Say whether you're going
                          <ArrowUpRight size={15} aria-hidden="true" />
                        </a>
                      ) : (
                        "RSVPs for this event are closed."
                      )}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
