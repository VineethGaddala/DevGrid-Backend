-- Remove queued digest work and digest push jobs before deleting digest notifications.
BEGIN;

DELETE FROM "OutboxJob"
WHERE "type" = 'WEEKLY_DIGEST'
   OR "dedupeKey" LIKE 'weekly-digest:%'
   OR (
     "type" = 'PUSH_NOTIFICATION'
     AND "payload"->>'notificationId' IN (
       SELECT "id" FROM "Notification" WHERE "type" = 'WEEKLY_DIGEST'
     )
   );

DELETE FROM "Notification" WHERE "type" = 'WEEKLY_DIGEST';

-- PostgreSQL enum values cannot be dropped directly, so replace the enum.
CREATE TYPE "NotificationType_new" AS ENUM ('CHEER', 'MILESTONE');
ALTER TABLE "Notification"
  ALTER COLUMN "type" TYPE "NotificationType_new"
  USING ("type"::text::"NotificationType_new");
ALTER TYPE "NotificationType" RENAME TO "NotificationType_old";
ALTER TYPE "NotificationType_new" RENAME TO "NotificationType";
DROP TYPE "public"."NotificationType_old";

ALTER TABLE "NotificationPreference" DROP COLUMN "digestPush";

COMMIT;
