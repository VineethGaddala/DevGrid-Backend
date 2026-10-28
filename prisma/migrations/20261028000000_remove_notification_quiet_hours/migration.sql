-- Quiet-hour settings are no longer used when delivering push notifications.
ALTER TABLE "NotificationPreference"
  DROP COLUMN "quietHoursStart",
  DROP COLUMN "quietHoursEnd",
  DROP COLUMN "timezone";
