-- DropForeignKey
ALTER TABLE "UserNodeProgress" DROP CONSTRAINT "UserNodeProgress_completedByAssessmentAttemptId_fkey";

-- DropForeignKey
ALTER TABLE "UserProjectProgress" DROP CONSTRAINT "UserProjectProgress_approvedById_fkey";

-- DropIndex
DROP INDEX "AssessmentIntegrityEvent_stageAttemptId_serverReceivedAt_idx";

-- DropIndex
DROP INDEX "UserNodeProgress_completedByAssessmentAttemptId_key";

-- AlterTable
ALTER TABLE "User"
  DROP COLUMN "isVerified",
  DROP COLUMN "lastLoginAt";

-- AlterTable
ALTER TABLE "Path"
  DROP COLUMN "technologiesJson";

-- AlterTable
ALTER TABLE "UserNodeProgress"
  DROP COLUMN "completedByAssessmentAttemptId";

-- AlterTable
ALTER TABLE "ResourceAssessment"
  DROP COLUMN "transcriptText";

-- AlterTable
ALTER TABLE "AssessmentAttempt"
  DROP COLUMN "nodeTitleSnapshot",
  DROP COLUMN "technologiesSnapshot";

-- AlterTable
ALTER TABLE "AssessmentStageAttempt"
  DROP COLUMN "responsesJson";

-- AlterTable
ALTER TABLE "AssessmentIntegrityEvent"
  DROP COLUMN "serverReceivedAt";

-- AlterTable
ALTER TABLE "PushSubscription"
  DROP COLUMN "lastUsedAt";

-- AlterTable
ALTER TABLE "OutboxJob"
  DROP COLUMN "processedAt";

-- AlterTable
ALTER TABLE "PathProject"
  DROP COLUMN "stage";

-- AlterTable
ALTER TABLE "UserProjectProgress"
  DROP COLUMN "approvedById";

-- CreateIndex
CREATE INDEX "AssessmentIntegrityEvent_stageAttemptId_clientOccurredAt_idx"
  ON "AssessmentIntegrityEvent"("stageAttemptId", "clientOccurredAt");
