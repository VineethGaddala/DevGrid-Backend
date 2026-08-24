-- One role uses one league in each competition cycle.
-- Move memberships and historical activities to the first-created league.
WITH "league_map" AS (
    SELECT
        "id",
        FIRST_VALUE("id") OVER (
            PARTITION BY "cycleId"
            ORDER BY "createdAt" ASC, "id" ASC
        ) AS "primaryLeagueId"
    FROM "PeerLeague"
)
UPDATE "PeerLeagueMember" AS "membership"
SET "leagueId" = "league_map"."primaryLeagueId"
FROM "league_map"
WHERE "membership"."leagueId" = "league_map"."id"
  AND "membership"."leagueId" <> "league_map"."primaryLeagueId";

WITH "league_map" AS (
    SELECT
        "id",
        FIRST_VALUE("id") OVER (
            PARTITION BY "cycleId"
            ORDER BY "createdAt" ASC, "id" ASC
        ) AS "primaryLeagueId"
    FROM "PeerLeague"
)
UPDATE "CompetitionActivity" AS "activity"
SET "leagueId" = "league_map"."primaryLeagueId"
FROM "league_map"
WHERE "activity"."leagueId" = "league_map"."id"
  AND "activity"."leagueId" <> "league_map"."primaryLeagueId";

WITH "ranked_leagues" AS (
    SELECT
        "id",
        ROW_NUMBER() OVER (
            PARTITION BY "cycleId"
            ORDER BY "createdAt" ASC, "id" ASC
        ) AS "position"
    FROM "PeerLeague"
)
DELETE FROM "PeerLeague"
USING "ranked_leagues"
WHERE "PeerLeague"."id" = "ranked_leagues"."id"
  AND "ranked_leagues"."position" > 1;

UPDATE "PeerLeague"
SET "name" = 'Role League', "capacity" = 100;

ALTER TABLE "PeerLeague" ALTER COLUMN "capacity" SET DEFAULT 100;

ALTER TABLE "CompetitionProfile"
DROP COLUMN "visibility",
DROP COLUMN "aliasSeed";

DROP TYPE "CompetitionVisibility";
