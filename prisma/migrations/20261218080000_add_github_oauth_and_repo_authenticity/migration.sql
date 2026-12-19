-- CreateEnum
CREATE TYPE "AuthenticityStatus" AS ENUM ('NOT_CHECKED', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "AuthenticityRiskLevel" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "githubAvatarUrl" TEXT,
ADD COLUMN     "githubConnectedAt" TIMESTAMP(3),
ADD COLUMN     "githubId" TEXT,
ADD COLUMN     "githubLogin" TEXT,
ADD COLUMN     "githubVerifiedEmails" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "UserProjectProgress" ADD COLUMN     "unlockedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ProjectSubmission" ADD COLUMN     "authenticityCheckedAt" TIMESTAMP(3),
ADD COLUMN     "authenticityError" TEXT,
ADD COLUMN     "authenticityReportJson" JSONB,
ADD COLUMN     "authenticityRiskLevel" "AuthenticityRiskLevel",
ADD COLUMN     "authenticityStatus" "AuthenticityStatus" NOT NULL DEFAULT 'NOT_CHECKED',
ADD COLUMN     "submittedGitHubLogin" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "User_githubId_key" ON "User"("githubId");

-- CreateIndex
CREATE INDEX "User_githubLogin_idx" ON "User"("githubLogin");

-- CreateIndex
CREATE INDEX "ProjectSubmission_authenticityStatus_idx" ON "ProjectSubmission"("authenticityStatus");

-- CreateIndex
CREATE INDEX "ProjectSubmission_authenticityRiskLevel_idx" ON "ProjectSubmission"("authenticityRiskLevel");
