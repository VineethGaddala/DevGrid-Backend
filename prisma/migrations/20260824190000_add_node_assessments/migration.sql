-- Evolve roadmap JSON into stable learning nodes while preserving legacy order and resources.
UPDATE "Path" AS path
SET "technologiesJson" = COALESCE((
  SELECT jsonb_agg(
    jsonb_build_object(
      'id', COALESCE(NULLIF(node.value->>'id', ''), 'node-' || path.id || '-' || node.ordinality),
      'order', COALESCE((node.value->>'order')::integer, node.ordinality::integer),
      'title', COALESCE(NULLIF(node.value->>'title', ''), node.value->>'name'),
      'icon', COALESCE(NULLIF(node.value->>'icon', ''), 'school'),
      'technologies', CASE
        WHEN jsonb_typeof(node.value->'technologies') = 'array' THEN node.value->'technologies'
        ELSE jsonb_build_array(node.value->>'name')
      END,
      'resources', COALESCE((
        SELECT jsonb_agg(
          resource.value || jsonb_build_object(
            'id', COALESCE(
              NULLIF(resource.value->>'id', ''),
              'resource-' || path.id || '-' || node.ordinality || '-' || resource.ordinality
            ),
            'isPrimary', CASE
              WHEN upper(resource.value->>'type') <> 'VIDEO' THEN false
              WHEN resource.value->>'isPrimary' = 'true' THEN true
              WHEN lower(resource.value->>'title') = 'primary' THEN true
              ELSE NOT EXISTS (
                SELECT 1
                FROM jsonb_array_elements(COALESCE(node.value->'resources', '[]'::jsonb))
                  WITH ORDINALITY AS earlier(value, ordinality)
                WHERE upper(earlier.value->>'type') = 'VIDEO'
                  AND earlier.ordinality < resource.ordinality
              )
            END
          )
          ORDER BY resource.ordinality
        )
        FROM jsonb_array_elements(COALESCE(node.value->'resources', '[]'::jsonb))
          WITH ORDINALITY AS resource(value, ordinality)
      ), '[]'::jsonb)
    )
    ORDER BY COALESCE((node.value->>'order')::integer, node.ordinality::integer)
  )
  FROM jsonb_array_elements(COALESCE(path."technologiesJson", '[]'::jsonb))
    WITH ORDINALITY AS node(value, ordinality)
), '[]'::jsonb);

-- Evolve existing learner progress in place so completed progress is retained.
ALTER TABLE "UserTechnologyProgress" RENAME TO "UserNodeProgress";
ALTER TABLE "UserNodeProgress" RENAME COLUMN "technologyName" TO "nodeTitle";
ALTER TABLE "UserNodeProgress" ADD COLUMN "nodeId" TEXT;

UPDATE "UserNodeProgress" AS progress
SET "nodeId" = matched.node_id,
    "nodeTitle" = matched.node_title
FROM (
  SELECT
    progress_inner.id AS progress_id,
    node.value->>'id' AS node_id,
    node.value->>'title' AS node_title
  FROM "UserNodeProgress" AS progress_inner
  JOIN "UserPath" AS user_path ON user_path.id = progress_inner."userPathId"
  JOIN "Path" AS path ON path.id = user_path."pathId"
  JOIN LATERAL jsonb_array_elements(path."technologiesJson") AS node(value)
    ON COALESCE((node.value->>'order')::integer, -1) = progress_inner."order"
       OR lower(node.value->>'title') = lower(progress_inner."nodeTitle")
) AS matched
WHERE progress.id = matched.progress_id;

ALTER TABLE "UserNodeProgress" ALTER COLUMN "nodeId" SET NOT NULL;
DROP INDEX "UserTechnologyProgress_userPathId_technologyName_key";
CREATE UNIQUE INDEX "UserNodeProgress_userPathId_nodeId_key"
  ON "UserNodeProgress"("userPathId", "nodeId");
CREATE INDEX "UserNodeProgress_userPathId_order_idx"
  ON "UserNodeProgress"("userPathId", "order");

CREATE TYPE "AssessmentBankStatus" AS ENUM (
  'DRAFT', 'GENERATION_QUEUED', 'GENERATING', 'REVIEW_REQUIRED', 'PUBLISHED', 'FAILED', 'ARCHIVED'
);
CREATE TYPE "AssessmentAttemptStatus" AS ENUM ('IN_PROGRESS', 'MASTERED', 'INVALIDATED');
CREATE TYPE "AssessmentDifficulty" AS ENUM ('EASY', 'MEDIUM', 'ADVANCED');
CREATE TYPE "AssessmentStageStatus" AS ENUM ('IN_PROGRESS', 'PASSED', 'FAILED');

CREATE TABLE "ResourceAssessment" (
  "id" TEXT NOT NULL,
  "pathId" TEXT NOT NULL,
  "nodeId" TEXT NOT NULL,
  "resourceId" TEXT NOT NULL,
  "resourceUrlSnapshot" TEXT NOT NULL,
  "nodeTechnologies" TEXT[] NOT NULL,
  "transcriptFormat" TEXT,
  "transcriptText" TEXT,
  "transcriptHash" TEXT,
  "transcriptSectionsJson" JSONB NOT NULL DEFAULT '[]',
  "questionBankJson" JSONB NOT NULL DEFAULT '[]',
  "bankRevision" INTEGER NOT NULL DEFAULT 0,
  "status" "AssessmentBankStatus" NOT NULL DEFAULT 'DRAFT',
  "generationError" TEXT,
  "sourceName" TEXT,
  "authorizationBasis" TEXT,
  "authorizationConfirmedAt" TIMESTAMP(3),
  "createdById" TEXT NOT NULL,
  "publishedById" TEXT,
  "publishedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ResourceAssessment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AssessmentAttempt" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "userPathId" TEXT NOT NULL,
  "nodeProgressId" TEXT NOT NULL,
  "resourceAssessmentId" TEXT NOT NULL,
  "bankRevision" INTEGER NOT NULL,
  "nodeTitleSnapshot" TEXT NOT NULL,
  "technologiesSnapshot" TEXT[] NOT NULL,
  "status" "AssessmentAttemptStatus" NOT NULL DEFAULT 'IN_PROGRESS',
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AssessmentAttempt_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AssessmentStageAttempt" (
  "id" TEXT NOT NULL,
  "assessmentAttemptId" TEXT NOT NULL,
  "difficulty" "AssessmentDifficulty" NOT NULL,
  "attemptNumber" INTEGER NOT NULL,
  "questionSetJson" JSONB NOT NULL,
  "responsesJson" JSONB NOT NULL DEFAULT '[]',
  "totalQuestions" INTEGER NOT NULL,
  "requiredCorrect" INTEGER NOT NULL,
  "correctCount" INTEGER,
  "status" "AssessmentStageStatus" NOT NULL DEFAULT 'IN_PROGRESS',
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "submittedAt" TIMESTAMP(3),
  CONSTRAINT "AssessmentStageAttempt_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "UserNodeProgress"
  ADD COLUMN "completedByAssessmentAttemptId" TEXT;

CREATE UNIQUE INDEX "ResourceAssessment_pathId_resourceId_key"
  ON "ResourceAssessment"("pathId", "resourceId");
CREATE INDEX "ResourceAssessment_pathId_nodeId_status_idx"
  ON "ResourceAssessment"("pathId", "nodeId", "status");
CREATE UNIQUE INDEX "AssessmentAttempt_userPathId_nodeProgressId_resourceAssessmentId_key"
  ON "AssessmentAttempt"("userPathId", "nodeProgressId", "resourceAssessmentId");
CREATE INDEX "AssessmentAttempt_userId_status_updatedAt_idx"
  ON "AssessmentAttempt"("userId", "status", "updatedAt");
CREATE UNIQUE INDEX "AssessmentStageAttempt_assessmentAttemptId_difficulty_attemptNumber_key"
  ON "AssessmentStageAttempt"("assessmentAttemptId", "difficulty", "attemptNumber");
CREATE INDEX "AssessmentStageAttempt_assessmentAttemptId_difficulty_status_idx"
  ON "AssessmentStageAttempt"("assessmentAttemptId", "difficulty", "status");
CREATE UNIQUE INDEX "AssessmentStageAttempt_one_in_progress_key"
  ON "AssessmentStageAttempt"("assessmentAttemptId") WHERE "status" = 'IN_PROGRESS';
CREATE UNIQUE INDEX "UserNodeProgress_completedByAssessmentAttemptId_key"
  ON "UserNodeProgress"("completedByAssessmentAttemptId");

ALTER TABLE "ResourceAssessment" ADD CONSTRAINT "ResourceAssessment_pathId_fkey"
  FOREIGN KEY ("pathId") REFERENCES "Path"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ResourceAssessment" ADD CONSTRAINT "ResourceAssessment_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ResourceAssessment" ADD CONSTRAINT "ResourceAssessment_publishedById_fkey"
  FOREIGN KEY ("publishedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AssessmentAttempt" ADD CONSTRAINT "AssessmentAttempt_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssessmentAttempt" ADD CONSTRAINT "AssessmentAttempt_userPathId_fkey"
  FOREIGN KEY ("userPathId") REFERENCES "UserPath"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssessmentAttempt" ADD CONSTRAINT "AssessmentAttempt_nodeProgressId_fkey"
  FOREIGN KEY ("nodeProgressId") REFERENCES "UserNodeProgress"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssessmentAttempt" ADD CONSTRAINT "AssessmentAttempt_resourceAssessmentId_fkey"
  FOREIGN KEY ("resourceAssessmentId") REFERENCES "ResourceAssessment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssessmentStageAttempt" ADD CONSTRAINT "AssessmentStageAttempt_assessmentAttemptId_fkey"
  FOREIGN KEY ("assessmentAttemptId") REFERENCES "AssessmentAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserNodeProgress" ADD CONSTRAINT "UserNodeProgress_completedByAssessmentAttemptId_fkey"
  FOREIGN KEY ("completedByAssessmentAttemptId") REFERENCES "AssessmentAttempt"("id") ON DELETE SET NULL ON UPDATE CASCADE;
