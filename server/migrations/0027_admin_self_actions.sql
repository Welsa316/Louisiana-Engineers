-- 0027: an administrator who is also a professional (usually a mentor)
-- never decides anything about their own profile. Their review, photo,
-- verified badge, and hiding or restoring their profile go to another
-- administrator, the way a report about an administrator already does
-- (0007). The two-administrator minimum (0013) means someone else can
-- always act; a chapter administrator's own profile is decided by an
-- administrator for every region.
--
-- 1. assert_not_own_profile raises mest.own_profile (the API answers
--    409 { code: 'own_profile' }).
-- 2. admin_review_profile, admin_review_photo, admin_set_verified,
--    admin_hide_profile and admin_restore_profile call it. Each is
--    re-created from its latest definition (0020, 0022) with that one line
--    added after the region check.
-- 3. notify_admins (0023) leaves out the administrator a notice is about,
--    so their own submission does not tell them it is waiting.
--
-- The queues leave the caller's own items out in the services
-- (listReviews, getReview, listPhotos).

-- 1. The guard --------------------------------------------------------------

CREATE FUNCTION assert_not_own_profile(target uuid) RETURNS void
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $$
BEGIN
  IF target IS NOT NULL AND target = app_uid() THEN
    RAISE EXCEPTION 'mest.own_profile' USING ERRCODE = '42501',
      DETAIL = 'another administrator decides about this profile';
  END IF;
END
$$;

REVOKE EXECUTE ON FUNCTION assert_not_own_profile(uuid) FROM PUBLIC, app_user;

-- 2. The administrator functions ---------------------------------------------

-- From 0020.
CREATE OR REPLACE FUNCTION admin_review_profile(review_id uuid, decision review_decision, notes text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  review profile_reviews%ROWTYPE;
  first_name_value text;
  clean_notes text := nullif(btrim(coalesce(notes, '')), '');
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'mest.forbidden' USING ERRCODE = '42501';
  END IF;
  IF admin_review_profile.decision IS NULL THEN
    RAISE EXCEPTION 'mest.invalid_decision' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO review FROM profile_reviews r WHERE r.id = review_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mest.not_found' USING ERRCODE = '23514';
  END IF;
  PERFORM assert_admin_covers(review.profile_id);
  PERFORM assert_not_own_profile(review.profile_id);
  IF review.decision IS NOT NULL THEN
    RAISE EXCEPTION 'mest.review_closed' USING ERRCODE = '23514';
  END IF;

  -- Only a complete professional record can be listed.
  IF admin_review_profile.decision = 'approved' AND NOT EXISTS (
    SELECT 1 FROM professional_details d JOIN profiles p ON p.id = d.profile_id
     WHERE d.profile_id = review.profile_id AND p.kind = 'professional' AND p.bio IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'mest.profile_incomplete' USING ERRCODE = '23514';
  END IF;

  -- The snapshot records what was actually decided on.
  UPDATE profile_reviews r
     SET reviewer_id = app_uid(), decision = admin_review_profile.decision, notes = clean_notes, decided_at = now(),
         snapshot = profile_snapshot(review.profile_id)
   WHERE r.id = review_id;
  UPDATE profiles p SET approval_state = admin_review_profile.decision::text::approval_state WHERE p.id = review.profile_id;
  SELECT p.first_name INTO first_name_value FROM profiles p WHERE p.id = review.profile_id;

  IF admin_review_profile.decision = 'approved' THEN
    PERFORM create_notification(
      review.profile_id, 'profile', 'Your profile is approved',
      'Your profile is now part of the MEST Network directory.',
      '/network/me', 'profile-approved', jsonb_build_object('firstName', first_name_value), true,
      'profile_review', review_id
    );
  ELSE
    PERFORM create_notification(
      review.profile_id, 'profile', 'Your profile needs changes',
      coalesce(clean_notes, 'An administrator asked for changes before your profile is listed.'),
      '/network/me', 'profile-declined', jsonb_build_object('firstName', first_name_value, 'notes', clean_notes), true,
      'profile_review', review_id
    );
  END IF;
  PERFORM write_audit(
    'profile.' || admin_review_profile.decision::text, 'profile', review.profile_id,
    jsonb_build_object('review_id', review_id, 'notes', clean_notes)
  );
END
$$;

-- From 0022.
CREATE OR REPLACE FUNCTION admin_review_photo(photo_id uuid, decision photo_status) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  ph profile_photos%ROWTYPE;
  first_name_value text;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'mest.forbidden' USING ERRCODE = '42501';
  END IF;
  IF admin_review_photo.decision IS NULL OR admin_review_photo.decision = 'pending' THEN
    RAISE EXCEPTION 'mest.invalid_decision' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO ph FROM profile_photos p WHERE p.id = admin_review_photo.photo_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mest.not_found' USING ERRCODE = '23514';
  END IF;
  PERFORM assert_admin_covers(ph.profile_id);
  PERFORM assert_not_own_profile(ph.profile_id);
  IF ph.status = admin_review_photo.decision THEN
    RAISE EXCEPTION 'mest.review_closed' USING ERRCODE = '23514';
  END IF;

  UPDATE profile_photos p
     SET status = admin_review_photo.decision, reviewed_by = app_uid(), reviewed_at = now()
   WHERE p.id = ph.id;

  SELECT p.first_name INTO first_name_value FROM profiles p WHERE p.id = ph.profile_id;
  IF admin_review_photo.decision = 'approved' THEN
    PERFORM create_notification(
      ph.profile_id, 'profile', 'Your profile photo is approved',
      'Your photo now shows on your profile in place of your initials.',
      '/network/settings/profile', 'photo-reviewed',
      jsonb_build_object('firstName', first_name_value, 'decision', 'approved'), true,
      'profile_photo', ph.id
    );
  ELSE
    PERFORM create_notification(
      ph.profile_id, 'profile', 'Your profile photo was not approved',
      'Your initials show on your profile instead. You can upload a different photo in Settings.',
      '/network/settings/profile', 'photo-reviewed',
      jsonb_build_object('firstName', first_name_value, 'decision', 'rejected'), true,
      'profile_photo', ph.id
    );
  END IF;
  PERFORM write_audit(
    'photo.' || admin_review_photo.decision::text, 'profile', ph.profile_id,
    jsonb_build_object('photo_id', ph.id, 'previous', ph.status::text)
  );
END
$$;

-- From 0020; unverifying is refused too, since the badge is another administrator's call either way.
CREATE OR REPLACE FUNCTION admin_set_verified(profile_id uuid, method verified_method) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  target uuid := admin_set_verified.profile_id;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'mest.forbidden' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM professional_details d WHERE d.profile_id = target) THEN
    RAISE EXCEPTION 'mest.not_found' USING ERRCODE = '23514';
  END IF;
  PERFORM assert_admin_covers(target);
  PERFORM assert_not_own_profile(target);
  IF method IS NULL THEN
    UPDATE professional_details d SET verified = false, verified_method = NULL, verified_at = NULL WHERE d.profile_id = target;
    PERFORM write_audit('profile.unverified', 'profile', target, '{}'::jsonb);
  ELSE
    UPDATE professional_details d SET verified = true, verified_method = method, verified_at = now() WHERE d.profile_id = target;
    PERFORM create_notification(
      target, 'profile', 'Your affiliation is verified',
      'An administrator verified your title and organization.',
      '/network/me', 'profile-verified', '{}'::jsonb, true, 'profile', target
    );
    PERFORM write_audit('profile.verified', 'profile', target, jsonb_build_object('method', method));
  END IF;
END
$$;

-- From 0020. Hiding from a report already never reaches the reported administrator (0007).
CREATE OR REPLACE FUNCTION admin_hide_profile(profile_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  target uuid := admin_hide_profile.profile_id;
  already timestamptz;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'mest.forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT p.admin_hidden_at INTO already FROM profiles p WHERE p.id = target FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mest.not_found' USING ERRCODE = '23514';
  END IF;
  PERFORM assert_admin_covers(target);
  PERFORM assert_admin_covers_role(target);
  PERFORM assert_not_own_profile(target);
  IF already IS NOT NULL THEN
    RETURN;
  END IF;
  UPDATE profiles p SET admin_hidden_at = now() WHERE p.id = target;
  -- A deletion in its grace period already turned mentoring off and holds
  -- the member's status in previous_status; saving 'off' over it would lose it.
  IF NOT EXISTS (
    SELECT 1 FROM account_deletions d
     WHERE d.profile_id = target AND d.canceled_at IS NULL AND d.executed_at IS NULL
  ) THEN
    -- paused_until stays, so a paused offer comes back paused until the same day.
    UPDATE mentorship_settings s SET previous_status = s.status, status = 'off'
     WHERE s.profile_id = target;
  END IF;
  PERFORM write_audit('profile.hidden', 'profile', target, '{}'::jsonb);
END
$$;

-- From 0020.
CREATE OR REPLACE FUNCTION admin_restore_profile(profile_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  target uuid := admin_restore_profile.profile_id;
  hidden timestamptz;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'mest.forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT p.admin_hidden_at INTO hidden FROM profiles p WHERE p.id = target FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mest.not_found' USING ERRCODE = '23514';
  END IF;
  PERFORM assert_admin_covers(target);
  PERFORM assert_admin_covers_role(target);
  PERFORM assert_not_own_profile(target);
  IF hidden IS NULL THEN
    RETURN;
  END IF;
  UPDATE profiles p SET admin_hidden_at = NULL WHERE p.id = target;
  -- During a grace period mentoring stays off and the saved status waits for
  -- cancel_account_deletion (or the sweep).
  IF NOT EXISTS (
    SELECT 1 FROM account_deletions d
     WHERE d.profile_id = target AND d.canceled_at IS NULL AND d.executed_at IS NULL
  ) THEN
    UPDATE mentorship_settings s
       SET status = coalesce(s.previous_status, s.status),
           paused_until = CASE WHEN coalesce(s.previous_status, s.status) = 'paused' THEN s.paused_until END,
           previous_status = NULL
     WHERE s.profile_id = target;
  END IF;
  PERFORM write_audit('profile.restored', 'profile', target, '{}'::jsonb);
END
$$;

-- 3. From 0023: never the administrator the notice is about.
CREATE OR REPLACE FUNCTION notify_admins(
  category notification_category, title text, body text, link text, template text, payload jsonb, email boolean,
  subject_profile uuid DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  admin_id uuid;
  subject_region text := (SELECT p.region FROM profiles p WHERE p.id = notify_admins.subject_profile);
BEGIN
  FOR admin_id IN
    SELECT a.profile_id
      FROM admin_roles a JOIN users u ON u.id = a.profile_id
     WHERE a.revoked_at IS NULL AND u.suspended_at IS NULL AND u.deleted_at IS NULL
       AND (notify_admins.subject_profile IS NULL OR a.region_id IS NULL OR a.region_id = subject_region)
       AND a.profile_id IS DISTINCT FROM notify_admins.subject_profile
     ORDER BY a.profile_id
  LOOP
    PERFORM create_notification(admin_id, category, title, body, link, template, payload, email);
  END LOOP;
END
$$;
