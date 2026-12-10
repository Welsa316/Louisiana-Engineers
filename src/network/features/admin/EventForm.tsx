/**
 * The details of an event: what the landing page and the RSVP page show.
 * Used to create an event and to edit one.
 */

import { useState, type FormEvent } from "react";
import { adminEventSchema, type AdminEventInput } from "@shared/schemas/events";
import { Field, Input, Notice, SwitchRow, Textarea } from "../../ui/ui";

export const EMPTY_EVENT: AdminEventInput = {
  title: "",
  date: "",
  time: "",
  location: "",
  format: "",
  description: "",
  published: true,
};

export function EventForm({
  initial,
  submitLabel,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  initial: AdminEventInput;
  submitLabel: string;
  pending: boolean;
  /** A refusal from the server, already in plain words. */
  error: string | null;
  onSubmit: (input: AdminEventInput) => void;
  onCancel?: () => void;
}) {
  const [draft, setDraft] = useState<AdminEventInput>(initial);
  const [invalid, setInvalid] = useState<string | null>(null);
  const set = <K extends keyof AdminEventInput>(key: K, value: AdminEventInput[K]) => setDraft((d) => ({ ...d, [key]: value }));

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = adminEventSchema.safeParse(draft);
    if (!parsed.success) {
      setInvalid(parsed.error.issues[0]?.message ?? "Check the details and try again.");
      return;
    }
    setInvalid(null);
    onSubmit(parsed.data);
  };

  const message = invalid ?? error;
  return (
    <form className="grid gap-5" onSubmit={submit} noValidate>
      <Field label="Title">
        {(id) => <Input id={id} value={draft.title} maxLength={120} required onChange={(e) => set("title", e.target.value)} />}
      </Field>
      <div className="pn-event-form-row">
        <Field label="Date">
          {(id) => <Input id={id} type="date" value={draft.date} required onChange={(e) => set("date", e.target.value)} />}
        </Field>
        <Field label="Time" optional hint="As people should read it, for example 10:00 AM.">
          {(id) => <Input id={id} value={draft.time} maxLength={40} onChange={(e) => set("time", e.target.value)} />}
        </Field>
      </div>
      <Field label="Place">
        {(id) => (
          <Input id={id} value={draft.location} maxLength={160} required onChange={(e) => set("location", e.target.value)} />
        )}
      </Field>
      <Field label="Kind of event" optional hint="A word or two, for example Social, Speaker talk or Workshop.">
        {(id) => <Input id={id} value={draft.format} maxLength={60} onChange={(e) => set("format", e.target.value)} />}
      </Field>
      <Field label="About the event" optional hint="What to expect, what to bring, the cost. Shown on the RSVP page.">
        {(id) => (
          <Textarea id={id} rows={5} value={draft.description} maxLength={2000} onChange={(e) => set("description", e.target.value)} />
        )}
      </Field>
      <SwitchRow
        title="Show on the homepage"
        note="Turn off for an event you only share by link."
        checked={draft.published}
        onChange={(v) => set("published", v)}
      />
      {message ? (
        <div role="alert">
          <Notice tone="warn">{message}</Notice>
        </div>
      ) : null}
      <div className="pn-event-form-actions">
        <button type="submit" className="btn btn-solid btn-sm" disabled={pending}>
          {pending ? "Saving" : submitLabel}
        </button>
        {onCancel ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}
