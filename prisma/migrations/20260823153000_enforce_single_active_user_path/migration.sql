-- Prevent a learner from having more than one active path at a time while
-- preserving any number of inactive path records for permanent alumni history.
CREATE UNIQUE INDEX "UserPath_one_active_path_per_user_key"
ON "UserPath" ("userId")
WHERE "isActive" = true;
