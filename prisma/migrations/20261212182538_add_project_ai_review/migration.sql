-- CreateEnum
CREATE TYPE "AiReviewStatus" AS ENUM ('NOT_REQUIRED', 'SKIPPED_UNVERIFIED', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "AiReviewVerdict" AS ENUM ('LOOKS_CLEAR', 'NEEDS_ATTENTION', 'INCOMPLETE');

-- AlterTable
ALTER TABLE "ProjectSubmission" ADD COLUMN     "aiReviewError" TEXT,
ADD COLUMN     "aiReviewJson" JSONB,
ADD COLUMN     "aiReviewStatus" "AiReviewStatus" NOT NULL DEFAULT 'NOT_REQUIRED',
ADD COLUMN     "aiReviewVerdict" "AiReviewVerdict",
ADD COLUMN     "aiReviewedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "ProjectSubmission_aiReviewStatus_idx" ON "ProjectSubmission"("aiReviewStatus");
