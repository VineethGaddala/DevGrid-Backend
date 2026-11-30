-- CreateEnum
CREATE TYPE "ProjectStage" AS ENUM ('FS_0', 'FS_1');

-- CreateEnum
CREATE TYPE "ProjectMode" AS ENUM ('INDIVIDUAL', 'GROUP');

-- CreateEnum
CREATE TYPE "ProjectStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "UserProjectStatus" AS ENUM ('LOCKED', 'NOT_SUBMITTED', 'SUBMITTED', 'UNDER_REVIEW', 'CHANGES_REQUESTED', 'RESUBMITTED', 'APPROVED');

-- CreateEnum
CREATE TYPE "ProjectSubmissionStatus" AS ENUM ('SUBMITTED', 'UNDER_REVIEW', 'CHANGES_REQUESTED', 'RESUBMITTED', 'APPROVED');

-- CreateEnum
CREATE TYPE "RepoVerificationStatus" AS ENUM ('VERIFIED', 'UNVERIFIED_UNAVAILABLE');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'PROJECT';

-- AlterTable
ALTER TABLE "NotificationPreference" ADD COLUMN     "projectsPush" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Path" ALTER COLUMN "technologiesJson" SET DEFAULT '[]';

-- AlterTable
ALTER TABLE "UserNodeProgress" RENAME CONSTRAINT "UserTechnologyProgress_pkey" TO "UserNodeProgress_pkey";

-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "problemStatement" TEXT NOT NULL,
    "learningObjectivesJson" JSONB NOT NULL DEFAULT '[]',
    "prerequisitesJson" JSONB NOT NULL DEFAULT '[]',
    "functionalRequirementsJson" JSONB NOT NULL DEFAULT '[]',
    "technicalRequirementsJson" JSONB NOT NULL DEFAULT '[]',
    "constraintsJson" JSONB NOT NULL DEFAULT '[]',
    "expectedDeliverablesJson" JSONB NOT NULL DEFAULT '[]',
    "evaluationRubricJson" JSONB NOT NULL DEFAULT '[]',
    "referenceResourcesJson" JSONB NOT NULL DEFAULT '[]',
    "submissionInstructions" TEXT NOT NULL,
    "stage" "ProjectStage" NOT NULL,
    "mode" "ProjectMode" NOT NULL DEFAULT 'INDIVIDUAL',
    "status" "ProjectStatus" NOT NULL DEFAULT 'DRAFT',
    "isAiReviewPilot" BOOLEAN NOT NULL DEFAULT false,
    "requiresGitHubActionsEvidence" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PathProject" (
    "id" TEXT NOT NULL,
    "pathId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "nodeId" TEXT,
    "order" INTEGER NOT NULL,
    "stage" "ProjectStage" NOT NULL,
    "isProgressionRequirement" BOOLEAN NOT NULL DEFAULT true,
    "requireNodeAssessmentBeforeSubmit" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PathProject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserProjectProgress" (
    "id" TEXT NOT NULL,
    "userPathId" TEXT NOT NULL,
    "pathProjectId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "status" "UserProjectStatus" NOT NULL DEFAULT 'LOCKED',
    "latestSubmissionId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserProjectProgress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectSubmission" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "userPathId" TEXT NOT NULL,
    "pathProjectId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "progressId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "repositoryUrl" TEXT NOT NULL,
    "repoOwner" TEXT NOT NULL,
    "repoName" TEXT NOT NULL,
    "branchName" TEXT,
    "commitSha" TEXT,
    "repoVerificationStatus" "RepoVerificationStatus" NOT NULL DEFAULT 'UNVERIFIED_UNAVAILABLE',
    "repoMetadataJson" JSONB,
    "liveUrl" TEXT,
    "notes" TEXT,
    "status" "ProjectSubmissionStatus" NOT NULL DEFAULT 'SUBMITTED',
    "decisionNote" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Project_slug_key" ON "Project"("slug");

-- CreateIndex
CREATE INDEX "Project_stage_status_idx" ON "Project"("stage", "status");

-- CreateIndex
CREATE INDEX "Project_status_idx" ON "Project"("status");

-- CreateIndex
CREATE INDEX "PathProject_pathId_nodeId_idx" ON "PathProject"("pathId", "nodeId");

-- CreateIndex
CREATE INDEX "PathProject_projectId_idx" ON "PathProject"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "PathProject_pathId_projectId_key" ON "PathProject"("pathId", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "PathProject_pathId_order_key" ON "PathProject"("pathId", "order");

-- CreateIndex
CREATE UNIQUE INDEX "UserProjectProgress_latestSubmissionId_key" ON "UserProjectProgress"("latestSubmissionId");

-- CreateIndex
CREATE INDEX "UserProjectProgress_userPathId_status_idx" ON "UserProjectProgress"("userPathId", "status");

-- CreateIndex
CREATE INDEX "UserProjectProgress_projectId_idx" ON "UserProjectProgress"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "UserProjectProgress_userPathId_pathProjectId_key" ON "UserProjectProgress"("userPathId", "pathProjectId");

-- CreateIndex
CREATE INDEX "ProjectSubmission_userId_projectId_submittedAt_idx" ON "ProjectSubmission"("userId", "projectId", "submittedAt");

-- CreateIndex
CREATE INDEX "ProjectSubmission_status_submittedAt_idx" ON "ProjectSubmission"("status", "submittedAt");

-- CreateIndex
CREATE INDEX "ProjectSubmission_pathProjectId_idx" ON "ProjectSubmission"("pathProjectId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectSubmission_progressId_version_key" ON "ProjectSubmission"("progressId", "version");

-- RenameForeignKey
ALTER TABLE "UserNodeProgress" RENAME CONSTRAINT "UserTechnologyProgress_userPathId_fkey" TO "UserNodeProgress_userPathId_fkey";

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PathProject" ADD CONSTRAINT "PathProject_pathId_fkey" FOREIGN KEY ("pathId") REFERENCES "Path"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PathProject" ADD CONSTRAINT "PathProject_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PathProject" ADD CONSTRAINT "PathProject_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "LearningNode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserProjectProgress" ADD CONSTRAINT "UserProjectProgress_userPathId_fkey" FOREIGN KEY ("userPathId") REFERENCES "UserPath"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserProjectProgress" ADD CONSTRAINT "UserProjectProgress_pathProjectId_fkey" FOREIGN KEY ("pathProjectId") REFERENCES "PathProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserProjectProgress" ADD CONSTRAINT "UserProjectProgress_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserProjectProgress" ADD CONSTRAINT "UserProjectProgress_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserProjectProgress" ADD CONSTRAINT "UserProjectProgress_latestSubmissionId_fkey" FOREIGN KEY ("latestSubmissionId") REFERENCES "ProjectSubmission"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSubmission" ADD CONSTRAINT "ProjectSubmission_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSubmission" ADD CONSTRAINT "ProjectSubmission_userPathId_fkey" FOREIGN KEY ("userPathId") REFERENCES "UserPath"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSubmission" ADD CONSTRAINT "ProjectSubmission_pathProjectId_fkey" FOREIGN KEY ("pathProjectId") REFERENCES "PathProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSubmission" ADD CONSTRAINT "ProjectSubmission_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSubmission" ADD CONSTRAINT "ProjectSubmission_progressId_fkey" FOREIGN KEY ("progressId") REFERENCES "UserProjectProgress"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSubmission" ADD CONSTRAINT "ProjectSubmission_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "AssessmentAttempt_userPathId_nodeProgressId_resourceAssessmentI" RENAME TO "AssessmentAttempt_userPathId_nodeProgressId_resourceAssessm_key";

-- RenameIndex
ALTER INDEX "AssessmentStageAttempt_assessmentAttemptId_difficulty_attemptNu" RENAME TO "AssessmentStageAttempt_assessmentAttemptId_difficulty_attem_key";

-- RenameIndex
ALTER INDEX "AssessmentStageAttempt_assessmentAttemptId_difficulty_status_id" RENAME TO "AssessmentStageAttempt_assessmentAttemptId_difficulty_statu_idx";
