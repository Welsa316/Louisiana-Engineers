-- 0024: email and password sign-in (02-technical-architecture.md section 5.1).
--
-- The owner asked for ordinary email and password accounts, with the email
-- verified first. The emailed link no longer signs anyone in: it opens the
-- set-password page, which is also how a forgotten password is replaced.
-- Magic-link sign-in goes away.
--
-- 1. users.password_hash and users.password_set_at. The hash is a
--    self-describing scrypt string made by server/src/auth/password.ts.
--    users stays unreadable by app_user (0002 revoked everything), so
--    neither column is ever reachable from a request's own role or from the
--    export.
-- 2. sign_in_attempts: one row per password sign-in, for the hourly limits
--    per address and per network address. A row is written before the
--    password is checked (so guesses still in flight count) and marked
--    `succeeded` when it matches. Failures are capped by one key and every
--    attempt by another, both checked before any hashing.
-- 3. config.sign_in_failures_per_hour and config.sign_in_attempts_per_hour,
--    validated by admin_update_config (re-created from 0023 with the two
--    new keys).
-- 4. ip_bucket(inet): the network address a per-IP limit counts by. IPv4 is
--    the address itself; IPv6 is its /64, since one connection is usually
--    handed a whole /64 and could otherwise rotate through it. Both the
--    email-link limit (auth_tokens) and the sign-in limits use it.
-- 5. When the deletion sweep turns a users row into a tombstone (email set
--    to NULL), a trigger clears the password and the address's sign-in
--    attempts, so execute_account_deletion is left as 0019 wrote it.

-- 1. Password columns --------------------------------------------------------------

ALTER TABLE users
  ADD COLUMN password_hash text,
  ADD COLUMN password_set_at timestamptz,
  ADD CONSTRAINT users_password_set_together CHECK ((password_hash IS NULL) = (password_set_at IS NULL));

-- Emailed links now set a password. Any magic link still unused is retired.
UPDATE auth_tokens SET used_at = now() WHERE purpose = 'magic-link' AND used_at IS NULL;
ALTER TABLE auth_tokens ALTER COLUMN purpose SET DEFAULT 'set-password';

-- 2. Sign-in attempts --------------------------------------------------------------

-- The network address a per-IP limit counts by: an IPv4 address as is, an
-- IPv6 address as its /64.
CREATE FUNCTION ip_bucket(ip inet) RETURNS inet
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT CASE WHEN family(ip) = 6 THEN set_masklen(network(set_masklen(ip, 64)), 64)::inet ELSE ip END
$$;

-- The email-link limiter counts auth_tokens by bucket from now on.
CREATE INDEX auth_tokens_ip_bucket_created_idx ON auth_tokens (ip_bucket(ip), created_at);

CREATE TABLE sign_in_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email citext NOT NULL,
  ip inet,
  succeeded boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sign_in_attempts_email_created_idx ON sign_in_attempts (email, created_at);
CREATE INDEX sign_in_attempts_ip_bucket_created_idx ON sign_in_attempts (ip_bucket(ip), created_at);
CREATE INDEX sign_in_attempts_created_idx ON sign_in_attempts (created_at);

-- Written and read by the auth module inside withSystem only.
REVOKE ALL ON sign_in_attempts FROM app_user;

-- 3. The new config keys -----------------------------------------------------------

INSERT INTO config (key, value) VALUES ('sign_in_failures_per_hour', '10'), ('sign_in_attempts_per_hour', '60');

-- From 0023, with sign_in_failures_per_hour and sign_in_attempts_per_hour added.
CREATE OR REPLACE FUNCTION admin_update_config(key text, value jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  previous jsonb;
  expiry int;
  reminders jsonb;
  item jsonb;
  last_day int := 0;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'mest.forbidden' USING ERRCODE = '42501';
  END IF;
  -- A network-wide change: an administrator for every region only.
  IF NOT is_admin_for(NULL) THEN
    RAISE EXCEPTION 'mest.out_of_region' USING ERRCODE = '42501';
  END IF;

  -- Expiry and reminder days validate against each other, so lock both rows
  -- (in a fixed order) before reading either; concurrent edits cannot then
  -- each pass and leave a reminder at or past the expiry.
  PERFORM 1 FROM config c WHERE c.key IN ('reminder_days', 'request_expiry_days') ORDER BY c.key FOR UPDATE;
  SELECT c.value INTO previous FROM config c WHERE c.key = admin_update_config.key FOR UPDATE;
  IF NOT FOUND OR value IS NULL THEN
    RAISE EXCEPTION 'mest.invalid_config' USING ERRCODE = '22023', DETAIL = 'unknown key';
  END IF;

  CASE admin_update_config.key
    WHEN 'request_expiry_days' THEN
      IF NOT config_is_int_between(value, 3, 60) THEN
        RAISE EXCEPTION 'mest.invalid_config' USING ERRCODE = '22023', DETAIL = 'request_expiry_days is 3..60';
      END IF;
      SELECT c.value INTO reminders FROM config c WHERE c.key = 'reminder_days';
      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(reminders) AS r
         WHERE r.value::numeric >= admin_update_config.value::numeric
      ) THEN
        RAISE EXCEPTION 'mest.invalid_config' USING ERRCODE = '22023',
          DETAIL = 'request_expiry_days must be above every reminder day';
      END IF;
    WHEN 'reminder_days' THEN
      IF jsonb_typeof(value) <> 'array' OR jsonb_array_length(value) > 2 THEN
        RAISE EXCEPTION 'mest.invalid_config' USING ERRCODE = '22023',
          DETAIL = 'reminder_days is an array of at most 2 days (reminders_sent counts to 2)';
      END IF;
      SELECT c.value::int INTO expiry FROM config c WHERE c.key = 'request_expiry_days';
      FOR item IN SELECT a.value FROM jsonb_array_elements(admin_update_config.value) WITH ORDINALITY AS a ORDER BY a.ordinality LOOP
        IF NOT config_is_int_between(item, last_day + 1, expiry - 1) THEN
          RAISE EXCEPTION 'mest.invalid_config' USING ERRCODE = '22023',
            DETAIL = 'reminder_days are ascending whole days below request_expiry_days';
        END IF;
        last_day := item::int;
      END LOOP;
    WHEN 'pending_cap' THEN
      IF NOT config_is_int_between(value, 1, 10) THEN
        RAISE EXCEPTION 'mest.invalid_config' USING ERRCODE = '22023', DETAIL = 'pending_cap is 1..10';
      END IF;
    WHEN 'default_max_active' THEN
      IF NOT config_is_int_between(value, 1, 10) THEN
        RAISE EXCEPTION 'mest.invalid_config' USING ERRCODE = '22023', DETAIL = 'default_max_active is 1..10';
      END IF;
    WHEN 'daily_request_limit' THEN
      IF NOT config_is_int_between(value, 1, 50) THEN
        RAISE EXCEPTION 'mest.invalid_config' USING ERRCODE = '22023', DETAIL = 'daily_request_limit is 1..50';
      END IF;
    WHEN 'daily_report_limit' THEN
      IF NOT config_is_int_between(value, 1, 20) THEN
        RAISE EXCEPTION 'mest.invalid_config' USING ERRCODE = '22023', DETAIL = 'daily_report_limit is 1..20';
      END IF;
    WHEN 'magic_links_per_hour' THEN
      IF NOT config_is_int_between(value, 1, 20) THEN
        RAISE EXCEPTION 'mest.invalid_config' USING ERRCODE = '22023', DETAIL = 'magic_links_per_hour is 1..20';
      END IF;
    WHEN 'sign_in_failures_per_hour' THEN
      IF NOT config_is_int_between(value, 3, 50) THEN
        RAISE EXCEPTION 'mest.invalid_config' USING ERRCODE = '22023', DETAIL = 'sign_in_failures_per_hour is 3..50';
      END IF;
    WHEN 'sign_in_attempts_per_hour' THEN
      IF NOT config_is_int_between(value, 10, 500) THEN
        RAISE EXCEPTION 'mest.invalid_config' USING ERRCODE = '22023', DETAIL = 'sign_in_attempts_per_hour is 10..500';
      END IF;
    WHEN 'platform_paused' THEN
      IF jsonb_typeof(value) <> 'boolean' THEN
        RAISE EXCEPTION 'mest.invalid_config' USING ERRCODE = '22023', DETAIL = 'platform_paused is a boolean';
      END IF;
    WHEN 'retention_months' THEN
      IF NOT config_is_int_between(value, 6, 60) THEN
        RAISE EXCEPTION 'mest.invalid_config' USING ERRCODE = '22023', DETAIL = 'retention_months is 6..60';
      END IF;
    ELSE
      RAISE EXCEPTION 'mest.invalid_config' USING ERRCODE = '22023', DETAIL = 'unknown key';
  END CASE;

  UPDATE config c SET value = admin_update_config.value, updated_at = now() WHERE c.key = admin_update_config.key;
  PERFORM write_audit(
    'config.updated', 'config', NULL,
    jsonb_build_object('key', admin_update_config.key, 'previous', previous, 'value', admin_update_config.value)
  );
END
$$;

-- 5. The password goes with the address ---------------------------------------------

CREATE FUNCTION users_forget_password() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.email IS NULL AND OLD.email IS NOT NULL THEN
    NEW.password_hash := NULL;
    NEW.password_set_at := NULL;
    DELETE FROM sign_in_attempts a WHERE a.email = OLD.email;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER users_forget_password
  BEFORE UPDATE OF email ON users
  FOR EACH ROW EXECUTE FUNCTION users_forget_password();

REVOKE EXECUTE ON FUNCTION users_forget_password() FROM PUBLIC, app_user;
