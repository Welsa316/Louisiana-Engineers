-- Changing the sign-in address from Account settings.
--
-- A signed-in member asks for a new address; a single-use token goes to that
-- address (auth_tokens, purpose 'email-change'), and the address changes only
-- when the link is opened. The token row names the account it belongs to,
-- which no other purpose does, and once confirmed it also keeps the address
-- it replaced (`replaced_email`).
--
-- Those rows are the account's address history, and the deletion sweep needs
-- it: the sweep clears the outbox, tokens and sign-in attempts of the
-- account's current address only, so without it everything sent to an
-- earlier address, or to one the member asked for and never confirmed,
-- would outlive the account. A trigger on the address column does that
-- clearing when the sweep sets the address to NULL. It works on the column
-- alone, so it holds whichever migration re-creates execute_account_deletion.
-- An address another account holds now is left alone: its rows are theirs.
--
-- When the address changes to another one, requests still pending are spent:
-- only one change can win.

ALTER TABLE auth_tokens
  ADD COLUMN user_id uuid REFERENCES users (id) ON DELETE CASCADE,
  ADD COLUMN replaced_email citext;

ALTER TABLE auth_tokens
  ADD CONSTRAINT auth_tokens_email_change_names_its_account
  CHECK ((purpose = 'email-change') = (user_id IS NOT NULL)),
  ADD CONSTRAINT auth_tokens_replaced_email_is_an_email_change
  CHECK (replaced_email IS NULL OR purpose = 'email-change');

CREATE INDEX auth_tokens_user_id_idx ON auth_tokens (user_id) WHERE user_id IS NOT NULL;

CREATE FUNCTION forget_email_change_tokens() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  history citext[];
BEGIN
  IF NEW.email IS NOT NULL THEN
    UPDATE auth_tokens t SET used_at = now() WHERE t.user_id = NEW.id AND t.used_at IS NULL;
    RETURN NULL;
  END IF;

  -- The account is being deleted: every address it used or asked for.
  SELECT coalesce(array_agg(DISTINCT v.address), '{}')
    INTO history
    FROM auth_tokens t
   CROSS JOIN LATERAL (VALUES (t.email), (t.replaced_email)) AS v (address)
   WHERE t.user_id = NEW.id
     AND v.address IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM users u WHERE u.email = v.address AND u.id <> NEW.id);

  DELETE FROM email_outbox o WHERE o.to_email = ANY (history);
  DELETE FROM sign_in_attempts a WHERE a.email = ANY (history);
  DELETE FROM auth_tokens t WHERE t.user_id = NEW.id OR t.email = ANY (history);
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION forget_email_change_tokens() FROM PUBLIC, app_user;

CREATE TRIGGER users_forget_email_change_tokens
  AFTER UPDATE OF email ON users
  FOR EACH ROW
  WHEN (OLD.email IS DISTINCT FROM NEW.email)
  EXECUTE FUNCTION forget_email_change_tokens();
