-- 0028: an administrator's wider reads apply only from the admin screens.
--
-- An administrator is usually also a member, and often a mentor. Until now
-- is_admin() widened every read they made, so on the ordinary pages
-- (profiles, contact, requests) an administrator who mentors saw every
-- student and every unlisted profile in full, where any other mentor sees a
-- student only once that student writes to them. Now the API turns
-- `app.admin_context` on (transaction-local, like app.user_id) only for the
-- admin routes (withAdmin), and the rules that widen reads ask for it:
--
-- 1. admin_context(): is_admin() and the setting is on.
-- 2. profile_access (0005) answers 'visible' to an administrator only in
--    that context; elsewhere they get what a member gets. Everything that
--    asks it (contact release, photos, availability, saving) follows.
-- 3. Every administrator read and update policy (0002, 0004, 0020, 0022,
--    0023) adds admin_context(). professional_details_read and the other
--    "follows the parent profile" policies follow profiles_admin_read.
--
-- is_admin() itself is unchanged: the admin_* functions and views are
-- reached only from the admin routes, and /auth/me and requireAdmin still
-- ask whether the account holds the role at all.

-- 1. The context ------------------------------------------------------------

CREATE FUNCTION admin_context() RETURNS boolean
LANGUAGE sql STABLE
SET search_path = public, pg_temp
AS $$
  SELECT coalesce(current_setting('app.admin_context', true), '') = 'on' AND is_admin()
$$;

-- 2. From 0005. --------------------------------------------------------------

CREATE OR REPLACE FUNCTION profile_access(id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM profiles p WHERE p.id = profile_access.id) THEN
    RETURN 'none';
  END IF;
  IF profile_access.id = app_uid() OR admin_context() THEN
    RETURN 'visible';
  END IF;
  -- A member in good standing keeps seeing the other party of an open request.
  IF is_member() AND is_counterparty(profile_access.id) THEN
    RETURN 'visible';
  END IF;
  RETURN profile_listed_access(profile_access.id, is_member());
END
$$;

-- 3. Policies ----------------------------------------------------------------

-- From 0023.
DROP POLICY profiles_admin_read ON profiles;
CREATE POLICY profiles_admin_read ON profiles FOR SELECT TO app_user
  USING (admin_context() AND is_admin_for(region));
DROP POLICY student_details_admin_read ON student_details;
CREATE POLICY student_details_admin_read ON student_details FOR SELECT TO app_user
  USING (admin_context() AND admin_covers_profile(profile_id));
DROP POLICY profile_reviews_admin_read ON profile_reviews;
CREATE POLICY profile_reviews_admin_read ON profile_reviews FOR SELECT TO app_user
  USING (admin_context() AND admin_covers_profile(profile_id));
DROP POLICY mentorship_relationships_admin_read ON mentorship_relationships;
CREATE POLICY mentorship_relationships_admin_read ON mentorship_relationships FOR SELECT TO app_user
  USING (admin_context() AND (admin_covers_profile(mentee_id) OR admin_covers_profile(mentor_id)));

-- From 0020.
DROP POLICY profiles_admin_update ON profiles;
CREATE POLICY profiles_admin_update ON profiles FOR UPDATE TO app_user
  USING (admin_context() AND is_admin_for(region)) WITH CHECK (admin_context() AND is_admin_for(region));
DROP POLICY professional_details_admin_update ON professional_details;
CREATE POLICY professional_details_admin_update ON professional_details FOR UPDATE TO app_user
  USING (admin_context() AND admin_covers_profile(profile_id))
  WITH CHECK (admin_context() AND admin_covers_profile(profile_id));

-- From 0022: anyone else reads an approved photo of a profile they may see.
DROP POLICY profile_photos_read ON profile_photos;
CREATE POLICY profile_photos_read ON profile_photos FOR SELECT TO app_user
  USING (
    profile_access(profile_id) = 'visible'
    AND (status = 'approved' OR profile_id = app_uid() OR (admin_context() AND admin_covers_profile(profile_id)))
  );

-- From 0002 and 0004.
DROP POLICY admin_roles_admin_read ON admin_roles;
CREATE POLICY admin_roles_admin_read ON admin_roles FOR SELECT TO app_user USING (admin_context());
DROP POLICY audit_log_admin_read ON audit_log;
CREATE POLICY audit_log_admin_read ON audit_log FOR SELECT TO app_user USING (admin_context());
DROP POLICY account_deletions_admin_read ON account_deletions;
CREATE POLICY account_deletions_admin_read ON account_deletions FOR SELECT TO app_user USING (admin_context());
DROP POLICY expertise_tags_admin_read ON expertise_tags;
CREATE POLICY expertise_tags_admin_read ON expertise_tags FOR SELECT TO app_user USING (admin_context());
