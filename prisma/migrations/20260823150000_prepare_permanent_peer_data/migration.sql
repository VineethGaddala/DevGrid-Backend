-- Preserve genuine technology milestones before the legacy competition enum is
-- narrowed. Cycle-only records have no meaning in permanent role communities.
UPDATE "CompetitionActivity"
SET "type" = 'MILESTONE_REACHED'
WHERE "type"::text = 'TECHNOLOGY_COMPLETED';

DELETE FROM "CompetitionActivity"
WHERE "type"::text IN ('CYCLE_STARTED', 'CYCLE_ENDED');

-- Remove jobs belonging to obsolete cycle notifications before deleting those
-- notifications. Notification.data and every non-cycle notification are kept.
DELETE FROM "OutboxJob" AS job
USING "Notification" AS notification
WHERE notification."type"::text = 'CYCLE'
  AND job."type" = 'PUSH_NOTIFICATION'
  AND job."payload"->>'notificationId' = notification."id";

DELETE FROM "Notification"
WHERE "type"::text = 'CYCLE';
