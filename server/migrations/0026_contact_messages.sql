-- The site's contact form (/contact).
--
-- Anyone can write, signed in or not, so the one way in is
-- `submit_contact_message`, a SECURITY DEFINER function that checks the
-- limits and queues one email to the organizers' address. The message itself
-- travels only in the outbox payload, which the sender empties once the email
-- is accepted (SECRET_PAYLOAD_TEMPLATES in server/src/email/outbox.ts).
-- `contact_messages` keeps when and from which network address a message
-- came, for the rate limit, and nothing else; rows older than a day go.

CREATE TABLE contact_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ip_bucket inet,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX contact_messages_bucket_created_idx ON contact_messages (ip_bucket, created_at);
CREATE INDEX contact_messages_created_idx ON contact_messages (created_at);

ALTER TABLE contact_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE contact_messages FROM PUBLIC, app_user;

-- Per network address: 3 an hour and 10 a day. Across the site: 60 an hour,
-- a ceiling that keeps a flood from many addresses from burying the inbox.
-- Lengths repeat shared/limits.ts (contactLimits).
CREATE FUNCTION submit_contact_message(
  sender_name text,
  reply_to citext,
  subject text,
  message text,
  ip inet DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  bucket inet := ip_bucket(submit_contact_message.ip);
BEGIN
  IF char_length(coalesce(btrim(sender_name), '')) NOT BETWEEN 1 AND 80
     OR char_length(coalesce(btrim(subject), '')) NOT BETWEEN 1 AND 120
     OR char_length(coalesce(btrim(message), '')) NOT BETWEEN 10 AND 4000
     OR reply_to IS NULL OR char_length(reply_to) > 254 OR reply_to !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RAISE EXCEPTION 'mest.invalid_message' USING ERRCODE = '22023';
  END IF;

  -- One sender at a time per address, and one at a time for the site-wide count.
  PERFORM pg_advisory_xact_lock(hashtextextended('contact-site', 0));
  IF bucket IS NOT NULL THEN
    IF (SELECT count(*) FROM contact_messages c
         WHERE c.ip_bucket = bucket AND c.created_at > now() - interval '1 hour') >= 3
       OR (SELECT count(*) FROM contact_messages c
         WHERE c.ip_bucket = bucket AND c.created_at > now() - interval '1 day') >= 10 THEN
      RAISE EXCEPTION 'mest.rate_limited' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF (SELECT count(*) FROM contact_messages c WHERE c.created_at > now() - interval '1 hour') >= 60 THEN
    RAISE EXCEPTION 'mest.rate_limited' USING ERRCODE = 'P0001';
  END IF;

  DELETE FROM contact_messages WHERE created_at < now() - interval '1 day';
  INSERT INTO contact_messages (ip_bucket) VALUES (bucket);

  -- The sender's address is the email's Reply-To, so it rides under its own
  -- key: enqueue_email strips `email` from every payload on purpose.
  PERFORM enqueue_email(
    'admin@mestnola.com',
    'contact-message',
    jsonb_build_object(
      'name', btrim(sender_name),
      'reply_to', reply_to::text,
      'subject', btrim(subject),
      'message', btrim(message)
    )
  );
END
$$;
