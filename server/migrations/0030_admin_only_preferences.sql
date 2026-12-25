-- Email preferences for an administrator with no member profile.
--
-- complete_onboarding creates a member's notification_preferences row. An
-- administrator who never joins as a member (ADMIN_EMAILS) has no such row:
-- create_notification then sends every email that is on by default, the
-- administrator digest included, with no switch to turn it off. The first
-- change such an administrator saves now creates the row, with the column
-- defaults the sender was already applying.
--
-- Only the key can be inserted, and only by an administrator for themselves.
-- Everyone else's row still starts with onboarding.

GRANT INSERT (profile_id) ON notification_preferences TO app_user;

CREATE POLICY notification_preferences_admin_insert ON notification_preferences FOR INSERT TO app_user
  WITH CHECK (profile_id = app_uid() AND is_admin());
