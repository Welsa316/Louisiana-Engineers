-- 0025_events: events the administrators manage, with a public RSVP link.
--
-- An administrator creates an event in Administration, Events. It shows on
-- the landing page's Events section when `published`, and it has an RSVP
-- address, /rsvp/<slug>, that anyone can open and answer without an
-- account: a name, an email, going / maybe / not going, and how many guests
-- they bring. The slug is a random 16-byte value made by the API; it is not
-- a credential (the administrators copy and share it), so it is stored as
-- it is, and "new link" replaces it so the old address stops working.
--
-- RSVPs never close by themselves. They are open while `rsvp_enabled` is
-- on and, when an administrator set one, until `rsvp_closes_at`. The event
-- date passing changes nothing.
--
-- One answer per email per event: answering again with the same email
-- replaces the earlier answer. Submissions are limited per network
-- (ip_bucket, 0024) per hour against a flood.
--
-- app_user reads and writes neither table. Every read and write is one of
-- the SECURITY DEFINER functions below: the public ones (public_events,
-- rsvp_event, submit_rsvp, event_image) answer to anyone, and every
-- admin_* one checks is_admin() first and audits. An RSVP's name and email
-- reach administrators only; the public sees counts.

CREATE TYPE rsvp_response AS ENUM ('going', 'maybe', 'not_going');

CREATE TABLE events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  starts_on date NOT NULL,
  -- Display time, for example "10:00 AM" or "6:30 to 8:30 PM". Empty for none.
  time_text text NOT NULL DEFAULT '' CHECK (char_length(time_text) <= 40),
  location text NOT NULL CHECK (char_length(location) BETWEEN 1 AND 160),
  -- Hike, Speaker talk, Networking meetup. Empty for none.
  format text NOT NULL DEFAULT '' CHECK (char_length(format) <= 60),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  -- Shown on the landing page.
  published boolean NOT NULL DEFAULT true,
  rsvp_slug text NOT NULL UNIQUE CHECK (rsvp_slug ~ '^[A-Za-z0-9_-]{16,64}$'),
  rsvp_enabled boolean NOT NULL DEFAULT true,
  rsvp_closes_at timestamptz,
  image bytea,
  image_type text CHECK (image_type IN ('image/jpeg', 'image/webp')),
  image_updated_at timestamptz,
  created_by uuid REFERENCES profiles (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT events_image_has_type CHECK ((image IS NULL) = (image_type IS NULL)),
  CONSTRAINT events_image_size CHECK (image IS NULL OR octet_length(image) BETWEEN 1 AND 600000),
  CONSTRAINT events_image_bytes_match_type CHECK (
    image IS NULL
    OR (image_type = 'image/jpeg' AND substring(image FROM 1 FOR 3) = '\xffd8ff'::bytea)
    OR (image_type = 'image/webp' AND substring(image FROM 1 FOR 4) = '\x52494646'::bytea
        AND substring(image FROM 9 FOR 4) = '\x57454250'::bytea)
  )
);
CREATE INDEX events_starts_on_idx ON events (starts_on);

CREATE TABLE event_rsvps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  email citext NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254 AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  response rsvp_response NOT NULL,
  guests int NOT NULL DEFAULT 0 CHECK (guests BETWEEN 0 AND 10),
  ip inet,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_rsvps_one_per_email UNIQUE (event_id, email)
);
CREATE INDEX event_rsvps_ip_bucket_updated_idx ON event_rsvps (ip_bucket(ip), updated_at);

ALTER TABLE events ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_rsvps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON events FROM app_user;
REVOKE ALL ON event_rsvps FROM app_user;

-- Helpers -------------------------------------------------------------------------

-- Whether an event takes RSVPs at `as_of`.
CREATE FUNCTION event_rsvp_open(e events, as_of timestamptz DEFAULT now()) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = public, pg_temp
AS $$
  SELECT e.rsvp_enabled AND (e.rsvp_closes_at IS NULL OR e.rsvp_closes_at > coalesce(as_of, now()))
$$;

-- Head counts for an event: each answer counts its guests too.
CREATE FUNCTION event_rsvp_counts(event_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'going', coalesce(sum(1 + r.guests) FILTER (WHERE r.response = 'going'), 0),
    'maybe', coalesce(sum(1 + r.guests) FILTER (WHERE r.response = 'maybe'), 0),
    'notGoing', coalesce(count(*) FILTER (WHERE r.response = 'not_going'), 0)
  )
  FROM event_rsvps r
  WHERE r.event_id = event_rsvp_counts.event_id
$$;

-- The public fields of an event, as the landing page and the RSVP page show it.
CREATE FUNCTION event_public_json(e events, as_of timestamptz DEFAULT now()) RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', e.id,
    'title', e.title,
    'date', to_char(e.starts_on, 'YYYY-MM-DD'),
    'time', e.time_text,
    'location', e.location,
    'format', e.format,
    'description', e.description,
    'rsvpOpen', event_rsvp_open(e, as_of),
    'rsvpClosesAt', e.rsvp_closes_at,
    'imageVersion', CASE WHEN e.image IS NULL THEN NULL ELSE extract(epoch FROM e.image_updated_at)::bigint END
  )
$$;

-- Public reads ----------------------------------------------------------------------

-- The landing page's events: every published one. The RSVP address is
-- included only while it takes answers, so a closed event links nowhere.
CREATE FUNCTION public_events(as_of timestamptz DEFAULT now()) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(
           event_public_json(e, as_of)
             || jsonb_build_object('rsvpSlug', CASE WHEN event_rsvp_open(e, as_of) THEN e.rsvp_slug END)
           ORDER BY e.starts_on, e.created_at), '[]'::jsonb)
    FROM events e
   WHERE e.published
$$;

-- The RSVP page: the event and its head counts, or null for an unknown
-- address. A closed event still answers, so the page can say it is closed.
CREATE FUNCTION rsvp_event(slug text, as_of timestamptz DEFAULT now()) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT event_public_json(e, as_of) || jsonb_build_object('counts', event_rsvp_counts(e.id))
    FROM events e
   WHERE e.rsvp_slug = rsvp_event.slug
$$;

-- An event's image, for /api/events/:id/image.
CREATE FUNCTION event_image(event_id uuid)
RETURNS TABLE (image bytea, content_type text, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT e.image, e.image_type, e.image_updated_at FROM events e WHERE e.id = event_image.event_id AND e.image IS NOT NULL
$$;

-- Public write ----------------------------------------------------------------------

-- Records an answer, or replaces the earlier one from the same email.
-- Returns whether it replaced one, and the new counts.
CREATE FUNCTION submit_rsvp(
  slug text,
  name text,
  email text,
  response rsvp_response,
  guests int,
  ip inet,
  as_of timestamptz DEFAULT now()
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  e events;
  clean_name text := btrim(regexp_replace(coalesce(submit_rsvp.name, ''), '\s+', ' ', 'g'));
  clean_email text := lower(btrim(coalesce(submit_rsvp.email, '')));
  people int := coalesce(submit_rsvp.guests, 0);
  -- Answers per network per hour, against a flood.
  per_hour constant int := 30;
  recent int;
  replaced boolean;
BEGIN
  SELECT * INTO e FROM events ev WHERE ev.rsvp_slug = submit_rsvp.slug;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mest.not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT event_rsvp_open(e, as_of) THEN
    RAISE EXCEPTION 'mest.rsvp_closed' USING ERRCODE = '55000';
  END IF;
  IF char_length(clean_name) NOT BETWEEN 1 AND 80
     OR char_length(clean_email) NOT BETWEEN 3 AND 254
     OR clean_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
     OR submit_rsvp.response IS NULL
     OR people NOT BETWEEN 0 AND 10 THEN
    RAISE EXCEPTION 'mest.invalid_rsvp' USING ERRCODE = '22023';
  END IF;
  -- Someone who is not going brings nobody.
  IF submit_rsvp.response = 'not_going' THEN
    people := 0;
  END IF;

  IF submit_rsvp.ip IS NOT NULL THEN
    -- One network's submissions queue here, so the count cannot be raced.
    PERFORM pg_advisory_xact_lock(hashtextextended('rsvp-ip:' || ip_bucket(submit_rsvp.ip)::text, 0));
    SELECT count(*) INTO recent
      FROM event_rsvps r
     WHERE ip_bucket(r.ip) = ip_bucket(submit_rsvp.ip)
       AND r.updated_at > coalesce(as_of, now()) - interval '1 hour';
    IF recent >= per_hour THEN
      RAISE EXCEPTION 'mest.rate_limited' USING ERRCODE = '54000';
    END IF;
  END IF;

  INSERT INTO event_rsvps AS r (event_id, name, email, response, guests, ip)
  VALUES (e.id, clean_name, clean_email, submit_rsvp.response, people, submit_rsvp.ip)
  ON CONFLICT ON CONSTRAINT event_rsvps_one_per_email DO UPDATE
     SET name = EXCLUDED.name,
         response = EXCLUDED.response,
         guests = EXCLUDED.guests,
         ip = EXCLUDED.ip,
         updated_at = now()
  RETURNING (r.created_at <> r.updated_at) INTO replaced;

  RETURN jsonb_build_object('replaced', replaced, 'counts', event_rsvp_counts(e.id));
END
$$;

-- Administration ----------------------------------------------------------------

CREATE FUNCTION admin_events(as_of timestamptz DEFAULT now()) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'mest.forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(
             event_public_json(e, as_of) || jsonb_build_object(
               'published', e.published,
               'rsvpEnabled', e.rsvp_enabled,
               'rsvpSlug', e.rsvp_slug,
               'counts', event_rsvp_counts(e.id),
               'createdAt', e.created_at,
               'updatedAt', e.updated_at
             ) ORDER BY e.starts_on DESC, e.created_at DESC), '[]'::jsonb)
      FROM events e
  );
END
$$;

CREATE FUNCTION admin_event_rsvps(event_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'mest.forbidden' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM events e WHERE e.id = admin_event_rsvps.event_id) THEN
    RAISE EXCEPTION 'mest.not_found' USING ERRCODE = 'P0002';
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', r.id,
             'name', r.name,
             'email', r.email,
             'response', r.response,
             'guests', r.guests,
             'createdAt', r.created_at,
             'updatedAt', r.updated_at
           ) ORDER BY r.response, r.updated_at DESC), '[]'::jsonb)
      FROM event_rsvps r
     WHERE r.event_id = admin_event_rsvps.event_id
  );
END
$$;

-- Creates an event (event_id null, with `new_slug` as its RSVP address) or
-- updates one. `payload` holds title, date, time, location, format,
-- description and published. Returns the event's id.
CREATE FUNCTION admin_save_event(event_id uuid, payload jsonb, new_slug text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  saved uuid;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'mest.forbidden' USING ERRCODE = '42501';
  END IF;
  BEGIN
    IF admin_save_event.event_id IS NULL THEN
      INSERT INTO events (title, starts_on, time_text, location, format, description, published, rsvp_slug, created_by)
      VALUES (
        btrim(payload ->> 'title'),
        (payload ->> 'date')::date,
        btrim(coalesce(payload ->> 'time', '')),
        btrim(payload ->> 'location'),
        btrim(coalesce(payload ->> 'format', '')),
        btrim(coalesce(payload ->> 'description', '')),
        coalesce((payload ->> 'published')::boolean, true),
        new_slug,
        app_uid()
      )
      RETURNING id INTO saved;
      PERFORM write_audit('event.created', 'event', saved, jsonb_build_object('title', payload ->> 'title'));
    ELSE
      UPDATE events e
         SET title = btrim(payload ->> 'title'),
             starts_on = (payload ->> 'date')::date,
             time_text = btrim(coalesce(payload ->> 'time', '')),
             location = btrim(payload ->> 'location'),
             format = btrim(coalesce(payload ->> 'format', '')),
             description = btrim(coalesce(payload ->> 'description', '')),
             published = coalesce((payload ->> 'published')::boolean, e.published),
             updated_at = now()
       WHERE e.id = admin_save_event.event_id
      RETURNING e.id INTO saved;
      IF saved IS NULL THEN
        RAISE EXCEPTION 'mest.not_found' USING ERRCODE = 'P0002';
      END IF;
      PERFORM write_audit('event.updated', 'event', saved, jsonb_build_object('title', payload ->> 'title'));
    END IF;
  EXCEPTION
    WHEN check_violation OR not_null_violation OR invalid_datetime_format OR datetime_field_overflow
      OR invalid_text_representation THEN
      RAISE EXCEPTION 'mest.invalid_event' USING ERRCODE = '22023';
  END;
  RETURN saved;
END
$$;

-- Turns the RSVP link on or off, and sets (or clears, with null) the moment
-- it stops taking answers.
CREATE FUNCTION admin_set_event_rsvp(event_id uuid, enabled boolean, closes_at timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'mest.forbidden' USING ERRCODE = '42501';
  END IF;
  IF enabled IS NULL THEN
    RAISE EXCEPTION 'mest.invalid_event' USING ERRCODE = '22023';
  END IF;
  UPDATE events e
     SET rsvp_enabled = admin_set_event_rsvp.enabled,
         rsvp_closes_at = admin_set_event_rsvp.closes_at,
         updated_at = now()
   WHERE e.id = admin_set_event_rsvp.event_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mest.not_found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM write_audit('event.rsvp_changed', 'event', admin_set_event_rsvp.event_id,
    jsonb_build_object('enabled', enabled, 'closesAt', closes_at));
END
$$;

-- Gives the event a new RSVP address; the old one stops working.
CREATE FUNCTION admin_reset_event_link(event_id uuid, new_slug text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'mest.forbidden' USING ERRCODE = '42501';
  END IF;
  UPDATE events e SET rsvp_slug = new_slug, updated_at = now() WHERE e.id = admin_reset_event_link.event_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mest.not_found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM write_audit('event.link_reset', 'event', admin_reset_event_link.event_id, '{}'::jsonb);
END
$$;

-- Sets the event's image, or removes it with null bytes.
CREATE FUNCTION admin_set_event_image(event_id uuid, bytes bytea, content_type text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'mest.forbidden' USING ERRCODE = '42501';
  END IF;
  BEGIN
    UPDATE events e
       SET image = bytes,
           image_type = CASE WHEN bytes IS NULL THEN NULL ELSE content_type END,
           image_updated_at = CASE WHEN bytes IS NULL THEN NULL ELSE now() END,
           updated_at = now()
     WHERE e.id = admin_set_event_image.event_id;
  EXCEPTION WHEN check_violation THEN
    RAISE EXCEPTION 'mest.invalid_image' USING ERRCODE = '22023';
  END;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mest.not_found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM write_audit('event.image_changed', 'event', admin_set_event_image.event_id,
    jsonb_build_object('removed', bytes IS NULL));
END
$$;

-- Deletes an event and every answer to it.
CREATE FUNCTION admin_delete_event(event_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  gone text;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'mest.forbidden' USING ERRCODE = '42501';
  END IF;
  DELETE FROM events e WHERE e.id = admin_delete_event.event_id RETURNING e.title INTO gone;
  IF gone IS NULL THEN
    RAISE EXCEPTION 'mest.not_found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM write_audit('event.deleted', 'event', admin_delete_event.event_id, jsonb_build_object('title', gone));
END
$$;

-- Removes one answer (a duplicate, or someone who asked to be taken off).
CREATE FUNCTION admin_delete_rsvp(rsvp_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  of_event uuid;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'mest.forbidden' USING ERRCODE = '42501';
  END IF;
  DELETE FROM event_rsvps r WHERE r.id = admin_delete_rsvp.rsvp_id RETURNING r.event_id INTO of_event;
  IF of_event IS NULL THEN
    RAISE EXCEPTION 'mest.not_found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM write_audit('event.rsvp_removed', 'event', of_event, '{}'::jsonb);
END
$$;

-- Grants --------------------------------------------------------------------------

REVOKE EXECUTE ON FUNCTION event_rsvp_open(events, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION event_rsvp_counts(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION event_public_json(events, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION event_rsvp_open(events, timestamptz) FROM app_user;
REVOKE EXECUTE ON FUNCTION event_rsvp_counts(uuid) FROM app_user;
REVOKE EXECUTE ON FUNCTION event_public_json(events, timestamptz) FROM app_user;

REVOKE EXECUTE ON FUNCTION public_events(timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION rsvp_event(text, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION event_image(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION submit_rsvp(text, text, text, rsvp_response, int, inet, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION admin_events(timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION admin_event_rsvps(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION admin_save_event(uuid, jsonb, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION admin_set_event_rsvp(uuid, boolean, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION admin_reset_event_link(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION admin_set_event_image(uuid, bytea, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION admin_delete_event(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION admin_delete_rsvp(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public_events(timestamptz) TO app_user;
GRANT EXECUTE ON FUNCTION rsvp_event(text, timestamptz) TO app_user;
GRANT EXECUTE ON FUNCTION event_image(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION submit_rsvp(text, text, text, rsvp_response, int, inet, timestamptz) TO app_user;
GRANT EXECUTE ON FUNCTION admin_events(timestamptz) TO app_user;
GRANT EXECUTE ON FUNCTION admin_event_rsvps(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION admin_save_event(uuid, jsonb, text) TO app_user;
GRANT EXECUTE ON FUNCTION admin_set_event_rsvp(uuid, boolean, timestamptz) TO app_user;
GRANT EXECUTE ON FUNCTION admin_reset_event_link(uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION admin_set_event_image(uuid, bytea, text) TO app_user;
GRANT EXECUTE ON FUNCTION admin_delete_event(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION admin_delete_rsvp(uuid) TO app_user;
