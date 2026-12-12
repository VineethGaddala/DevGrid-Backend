-- CreateEnum
CREATE TYPE "LearningNodeType" AS ENUM ('LESSON', 'PROJECT');

-- AlterTable
ALTER TABLE "LearningNode"
  ADD COLUMN "nodeType" "LearningNodeType" NOT NULL DEFAULT 'LESSON',
  ADD COLUMN "projectId" TEXT;

-- AlterTable
ALTER TABLE "PathNode"
  ADD COLUMN "isProgressionRequirement" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "UserNodeProgress"
  ADD COLUMN "isProgressionRequirement" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Project"
  ADD COLUMN "roleId" TEXT;

-- AlterTable
ALTER TABLE "UserProjectProgress"
  ADD COLUMN "nodeId" TEXT;

-- AlterTable
ALTER TABLE "ProjectSubmission"
  ADD COLUMN "nodeId" TEXT;

-- Backfill existing PathProject rows into PROJECT-type LearningNode + PathNode entries
CREATE TEMP TABLE "_migrated_path_projects" (
  "pathProjectId" TEXT NOT NULL,
  "pathId" TEXT NOT NULL,
  "roleId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "projectTitle" TEXT NOT NULL,
  "oldLessonNodeId" TEXT,
  "oldProjectOrder" INTEGER NOT NULL,
  "isProgressionRequirement" BOOLEAN NOT NULL,
  "newNodeId" TEXT NOT NULL
);

INSERT INTO "_migrated_path_projects" (
  "pathProjectId",
  "pathId",
  "roleId",
  "projectId",
  "projectTitle",
  "oldLessonNodeId",
  "oldProjectOrder",
  "isProgressionRequirement",
  "newNodeId"
)
SELECT
  pp."id",
  pp."pathId",
  p."roleId",
  pp."projectId",
  pr."title",
  pp."nodeId",
  pp."order",
  pp."isProgressionRequirement",
  gen_random_uuid()::text
FROM "PathProject" pp
JOIN "Path" p ON p."id" = pp."pathId"
JOIN "Project" pr ON pr."id" = pp."projectId";

INSERT INTO "LearningNode" (
  "id",
  "roleId",
  "nodeType",
  "projectId",
  "title",
  "icon",
  "technologies",
  "createdAt",
  "updatedAt"
)
SELECT
  m."newNodeId",
  m."roleId",
  'PROJECT',
  m."projectId",
  m."projectTitle",
  'code_blocks',
  ARRAY[]::TEXT[],
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "_migrated_path_projects" m;

-- Shift existing PathNode orders to negative values to prevent unique key collisions during interleaving
UPDATE "PathNode" SET "order" = -("order");

INSERT INTO "PathNode" ("pathId", "nodeId", "order", "isProgressionRequirement")
SELECT
  m."pathId",
  m."newNodeId",
  -(1000000 + ROW_NUMBER() OVER (ORDER BY m."pathId", m."oldProjectOrder", m."newNodeId"))::int,
  m."isProgressionRequirement"
FROM "_migrated_path_projects" m;

WITH combined_nodes AS (
  SELECT
    pn."pathId",
    pn."nodeId",
    CASE
      WHEN m."newNodeId" IS NOT NULL THEN COALESCE(ABS(lesson_pn."order"), 1000000)
      ELSE ABS(pn."order")
    END AS "anchorOrder",
    CASE WHEN m."newNodeId" IS NOT NULL THEN 1 ELSE 0 END AS "isProject",
    COALESCE(m."oldProjectOrder", 0) AS "projectOrder"
  FROM "PathNode" pn
  LEFT JOIN "_migrated_path_projects" m ON m."newNodeId" = pn."nodeId" AND m."pathId" = pn."pathId"
  LEFT JOIN "PathNode" lesson_pn ON lesson_pn."pathId" = m."pathId" AND lesson_pn."nodeId" = m."oldLessonNodeId"
),
ranked_nodes AS (
  SELECT
    "pathId",
    "nodeId",
    ROW_NUMBER() OVER (
      PARTITION BY "pathId"
      ORDER BY "anchorOrder" ASC, "isProject" ASC, "projectOrder" ASC, "nodeId" ASC
    )::int AS "finalOrder"
  FROM combined_nodes
)
UPDATE "PathNode" pn
SET "order" = r."finalOrder"
FROM ranked_nodes r
WHERE pn."pathId" = r."pathId" AND pn."nodeId" = r."nodeId";

-- Backfill UserProjectProgress.nodeId and ProjectSubmission.nodeId
UPDATE "UserProjectProgress" upp
SET "nodeId" = m."newNodeId"
FROM "_migrated_path_projects" m
WHERE upp."pathProjectId" = m."pathProjectId";

UPDATE "ProjectSubmission" ps
SET "nodeId" = m."newNodeId"
FROM "_migrated_path_projects" m
WHERE ps."pathProjectId" = m."pathProjectId";

-- Backfill UserNodeProgress rows for migrated PROJECT nodes and realign order values
UPDATE "UserNodeProgress" unp
SET "order" = pn."order",
    "isProgressionRequirement" = pn."isProgressionRequirement"
FROM "UserPath" up
JOIN "PathNode" pn ON pn."pathId" = up."pathId"
WHERE unp."userPathId" = up."id"
  AND unp."nodeId" = pn."nodeId";

INSERT INTO "UserNodeProgress" (
  "id",
  "userPathId",
  "nodeId",
  "nodeTitle",
  "order",
  "isProgressionRequirement",
  "status",
  "completedAt",
  "updatedAt"
)
SELECT
  gen_random_uuid()::text,
  up."id",
  pn."nodeId",
  ln."title",
  pn."order",
  pn."isProgressionRequirement",
  CASE
    WHEN upp."status" = 'APPROVED' THEN 'COMPLETED'::"ProgressStatus"
    WHEN upp."status" IS NOT NULL AND upp."status" <> 'LOCKED' THEN 'ACTIVE'::"ProgressStatus"
    ELSE 'LOCKED'::"ProgressStatus"
  END,
  upp."approvedAt",
  CURRENT_TIMESTAMP
FROM "UserPath" up
JOIN "PathNode" pn ON pn."pathId" = up."pathId"
JOIN "LearningNode" ln ON ln."id" = pn."nodeId"
LEFT JOIN "UserProjectProgress" upp ON upp."userPathId" = up."id" AND upp."nodeId" = pn."nodeId"
WHERE ln."nodeType" = 'PROJECT'
  AND NOT EXISTS (
    SELECT 1 FROM "UserNodeProgress" existing
    WHERE existing."userPathId" = up."id" AND existing."nodeId" = pn."nodeId"
  );

DROP TABLE "_migrated_path_projects";

-- Enforce NOT NULL now that backfill is complete
ALTER TABLE "UserProjectProgress" ALTER COLUMN "nodeId" SET NOT NULL;
ALTER TABLE "ProjectSubmission" ALTER COLUMN "nodeId" SET NOT NULL;

-- DropForeignKey
ALTER TABLE "PathProject" DROP CONSTRAINT "PathProject_nodeId_fkey";
ALTER TABLE "PathProject" DROP CONSTRAINT "PathProject_pathId_fkey";
ALTER TABLE "PathProject" DROP CONSTRAINT "PathProject_projectId_fkey";
ALTER TABLE "ProjectSubmission" DROP CONSTRAINT "ProjectSubmission_pathProjectId_fkey";
ALTER TABLE "UserProjectProgress" DROP CONSTRAINT "UserProjectProgress_pathProjectId_fkey";

-- DropIndex
DROP INDEX "ProjectSubmission_pathProjectId_idx";
DROP INDEX "UserProjectProgress_userPathId_pathProjectId_key";

-- AlterTable
ALTER TABLE "ProjectSubmission" DROP COLUMN "pathProjectId";
ALTER TABLE "UserProjectProgress" DROP COLUMN "pathProjectId";

-- DropTable
DROP TABLE "PathProject";

-- CreateIndex
CREATE INDEX "LearningNode_projectId_idx" ON "LearningNode"("projectId");
CREATE INDEX "Project_roleId_stage_status_idx" ON "Project"("roleId", "stage", "status");
CREATE INDEX "ProjectSubmission_userPathId_nodeId_idx" ON "ProjectSubmission"("userPathId", "nodeId");
CREATE INDEX "ProjectSubmission_nodeId_idx" ON "ProjectSubmission"("nodeId");
CREATE INDEX "UserProjectProgress_nodeId_idx" ON "UserProjectProgress"("nodeId");
CREATE UNIQUE INDEX "UserProjectProgress_userPathId_nodeId_key" ON "UserProjectProgress"("userPathId", "nodeId");
CREATE UNIQUE INDEX "UserProjectProgress_userPathId_projectId_key" ON "UserProjectProgress"("userPathId", "projectId");

-- AddForeignKey
ALTER TABLE "LearningNode" ADD CONSTRAINT "LearningNode_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Project" ADD CONSTRAINT "Project_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "UserProjectProgress" ADD CONSTRAINT "UserProjectProgress_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "LearningNode"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectSubmission" ADD CONSTRAINT "ProjectSubmission_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "LearningNode"("id") ON DELETE CASCADE ON UPDATE CASCADE;
