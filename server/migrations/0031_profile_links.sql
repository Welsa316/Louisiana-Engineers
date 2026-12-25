-- 0031_profile_links: links people add to their profile, years of experience
-- no longer asked for, and contact details only for people who have finished
-- signing up.

-- Years of experience -----------------------------------------------------------

-- Sign-up stopped asking. The numbers already given stay where they are,
-- readable only by their owner; nothing shows them any more.
ALTER TABLE professional_details ALTER COLUMN years_experience DROP NOT NULL;

-- Other links -------------------------------------------------------------------

CREATE FUNCTION https_links(items text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM unnest(items) AS i WHERE i IS NULL OR char_length(i) > 300 OR i !~* '^https://[^/\s]+'
  )
$$;

-- GitHub, a portfolio and so on, beside website_url. LinkedIn keeps its own
-- column, which is never public.
ALTER TABLE profiles ADD COLUMN links text[] NOT NULL DEFAULT '{}'
  CHECK (cardinality(links) <= 4 AND https_links(links));
GRANT SELECT (links) ON profiles TO app_user;

-- An erased account keeps no links (execute_account_deletion sets anonymized_at).
CREATE FUNCTION clear_links_on_tombstone() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.anonymized_at IS NOT NULL THEN
    NEW.links := '{}';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER profiles_tombstone_links BEFORE UPDATE OF anonymized_at ON profiles
  FOR EACH ROW EXECUTE FUNCTION clear_links_on_tombstone();

-- 0004's view with the links added and the experience band emptied. The band
-- read a missing number as "20+", so the column behind it goes (it was
-- computed from years_experience, which stays).
CREATE OR REPLACE VIEW profile_entries WITH (security_invoker = on) AS
SELECT
  p.id,
  p.kind,
  p.approval_state,
  p.visibility,
  p.first_name,
  p.last_name,
  p.credentials,
  p.region,
  p.location,
  p.bio,
  p.website_url,
  p.admin_hidden_at IS NOT NULL AS admin_hidden,
  p.last_active_at,
  p.created_at,
  d.title,
  d.organization,
  d.discipline_id,
  disc.label AS discipline_label,
  disc.group_name AS discipline_group,
  -- Always null since 0031; a view cannot lose a column in place.
  NULL::text AS experience_band,
  -- Enum arrays as text[], which the pg driver parses into string arrays.
  coalesce(d.participation, '{}')::text[] AS participation,
  coalesce(d.interests, '{}') AS interests,
  coalesce(d.verified, false) AS verified,
  coalesce((
    SELECT array_agg(t.label ORDER BY t.label)
      FROM profile_expertise pe JOIN expertise_tags t ON t.id = pe.tag_id
     WHERE pe.profile_id = p.id AND t.status <> 'rejected'
  ), '{}') AS tags,
  coalesce((
    SELECT array_agg(t.slug ORDER BY t.label)
      FROM profile_expertise pe JOIN expertise_tags t ON t.id = pe.tag_id
     WHERE pe.profile_id = p.id AND t.status = 'approved'
  ), '{}') AS tag_slugs,
  s.status AS mentor_status,
  coalesce((
    SELECT array_agg(mt.topic_id ORDER BY topic.sort_order, mt.topic_id)
      FROM mentor_topics mt JOIN mentorship_topics topic ON topic.id = mt.topic_id
     WHERE mt.profile_id = p.id
  ), '{}') AS mentor_topics,
  coalesce(s.audience, '{}')::text[] AS audience,
  s.format,
  s.mode,
  s.availability,
  s.duration_min,
  s.paused_until,
  mentor_has_capacity(p.id) AS has_capacity,
  coalesce(p.search_tsv, ''::tsvector) || coalesce(d.search_tsv, ''::tsvector) AS search_tsv,
  p.links
FROM profiles p
LEFT JOIN professional_details d ON d.profile_id = p.id
LEFT JOIN disciplines disc ON disc.id = d.discipline_id
LEFT JOIN mentorship_settings s ON s.profile_id = p.id;

ALTER TABLE professional_details DROP COLUMN experience_band;

-- 0004's snapshot with the links, which are public once approved, and without
-- years of experience.
CREATE OR REPLACE FUNCTION profile_snapshot(profile uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'kind', p.kind,
    'firstName', p.first_name,
    'lastName', p.last_name,
    'credentials', p.credentials,
    'location', p.location,
    'region', p.region,
    'bio', p.bio,
    'websiteUrl', p.website_url,
    'links', to_jsonb(nullif(p.links, '{}')),
    'visibility', p.visibility,
    'title', d.title,
    'organization', d.organization,
    'disciplineId', d.discipline_id,
    'participation', to_jsonb(d.participation),
    'interests', to_jsonb(d.interests),
    'expertise', (
      SELECT jsonb_agg(t.label ORDER BY t.label)
        FROM profile_expertise pe JOIN expertise_tags t ON t.id = pe.tag_id
       WHERE pe.profile_id = p.id
    ),
    'education', (
      SELECT jsonb_agg(jsonb_build_object('degree', e.degree, 'field', e.field, 'school', e.school, 'year', e.year)
                       ORDER BY e.year DESC, e.degree)
        FROM education e WHERE e.profile_id = p.id
    ),
    'mentorship', (
      SELECT jsonb_build_object(
               'status', s.status,
               'audience', to_jsonb(s.audience),
               'format', s.format,
               'mode', s.mode,
               'availability', s.availability,
               'durationMin', s.duration_min,
               'maxActive', s.max_active,
               'topics', (SELECT jsonb_agg(mt.topic_id ORDER BY mt.topic_id) FROM mentor_topics mt WHERE mt.profile_id = s.profile_id)
             )
        FROM mentorship_settings s WHERE s.profile_id = p.id
    )
  ))
    FROM profiles p
    LEFT JOIN professional_details d ON d.profile_id = p.id
   WHERE p.id = profile
$$;

-- A student's LinkedIn link, for the mentor they sent this request to, while
-- it is open. Null for anyone else. linkedin_url is not granted to app_user.
CREATE FUNCTION mentee_linkedin(request_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p.linkedin_url
    FROM mentorship_requests r
    JOIN profiles p ON p.id = r.mentee_id
   WHERE r.id = $1 AND r.mentor_id = app_uid() AND p.kind = 'student'
     AND is_member() AND is_counterparty(r.mentee_id)
$$;
REVOKE EXECUTE ON FUNCTION mentee_linkedin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mentee_linkedin(uuid) TO app_user;

-- Contact details ---------------------------------------------------------------

-- 0007's function, plus the finished sign-up.
CREATE OR REPLACE FUNCTION release_contact(profile_id uuid) RETURNS TABLE (method contact_method, value text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  me uuid := app_uid();
  target uuid := release_contact.profile_id;
  wanted contact_method[] := '{}';
  handed contact_method[];
  released contact_method[];
BEGIN
  IF me IS NULL OR NOT is_member() OR target IS NULL THEN
    RETURN;
  END IF;
  -- A confirmed email is not enough: until sign-up is finished there is no
  -- profile behind the account, and no email address or phone number for it.
  IF NOT EXISTS (SELECT 1 FROM profiles p WHERE p.id = me AND p.kind IS NOT NULL) THEN
    RETURN;
  END IF;

  IF profile_listed_access(target, true) = 'visible' THEN
    SELECT c.share_with_members INTO wanted FROM contact_preferences c WHERE c.profile_id = target;
  END IF;

  IF member_in_good_standing(target) THEN
    SELECT array_agg(DISTINCT m) INTO handed
      FROM mentorship_relationships rel
      JOIN mentorship_requests r ON r.id = rel.request_id
      CROSS JOIN LATERAL unnest(rel.shared_methods) AS m
     WHERE rel.mentee_id = me AND rel.mentor_id = target
       AND rel.completed_at IS NULL AND r.status = 'accepted';
  END IF;

  wanted := coalesce(wanted, '{}') || coalesce(handed, '{}');
  IF cardinality(wanted) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY SELECT v.method, v.value FROM contact_values(target, wanted) AS v;

  SELECT array_agg(v.method ORDER BY v.method) INTO released FROM contact_values(target, wanted) AS v;
  PERFORM audit_contact_viewed(target, released);
END
$$;
