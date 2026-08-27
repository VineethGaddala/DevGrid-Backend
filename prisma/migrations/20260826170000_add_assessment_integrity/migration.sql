CREATE TYPE "AssessmentIntegrityEventType" AS ENUM (
  'FULLSCREEN_EXIT',
  'PAGE_HIDDEN',
  'WINDOW_BLUR',
  'ASSESSMENT_EXIT',
  'COPY_ATTEMPT',
  'CONTEXT_MENU_ATTEMPT',
  'BLOCKED_SHORTCUT'
);

ALTER TABLE "AssessmentStageAttempt"
  ADD COLUMN "integrityViolationCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "integrityFailedAt" TIMESTAMP(3),
  ADD COLUMN "retryAvailableAt" TIMESTAMP(3);

CREATE TABLE "AssessmentIntegrityEvent" (
  "id" TEXT NOT NULL,
  "stageAttemptId" TEXT NOT NULL,
  "type" "AssessmentIntegrityEventType" NOT NULL,
  "countsAsViolation" BOOLEAN NOT NULL,
  "clientOccurredAt" TIMESTAMP(3) NOT NULL,
  "serverReceivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "metadata" JSONB,
  CONSTRAINT "AssessmentIntegrityEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AssessmentIntegrityEvent_stageAttemptId_serverReceivedAt_idx"
  ON "AssessmentIntegrityEvent"("stageAttemptId", "serverReceivedAt");

ALTER TABLE "AssessmentIntegrityEvent"
  ADD CONSTRAINT "AssessmentIntegrityEvent_stageAttemptId_fkey"
  FOREIGN KEY ("stageAttemptId") REFERENCES "AssessmentStageAttempt"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
