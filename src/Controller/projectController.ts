import { Request, Response } from "express";
import { AiReviewStatus, AuthenticityStatus, Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/prisma";
import { enqueueProjectAiReview } from "../services/aiCodeReview/projectAiReviewService";
import { enqueueProjectAuthenticityCheck } from "../services/repoAuthenticity/projectAuthenticityService";
import { triggerOutboxProcessing } from "../services/outboxRunner";
import { pathNodesInclude, toLearningNodes } from "../services/pathNodeLibraryService";
import { loadOrSyncUserPathProgress } from "../services/projectProgressionService";
import {
  GitHubRepoValidationError,
  parsePublicGitHubRepoUrl,
  verifyAndFetchGitHubRepoSnapshot,
} from "../services/githubRepoService";
import {
  isValidUuid,
  ProjectValidationError,
  validateOptionalLiveUrl,
} from "../services/projectValidationService";

const MAX_SUBMISSIONS_PER_PROGRESS = 5;
const SUBMISSION_COOLDOWN_MS = 60_000;

const inputJson = (value: unknown) => value as Prisma.InputJsonValue;

const sendError = (
  res: Response,
  status: number,
  message: string,
  code: string,
  details: unknown = {},
) => res.status(status).json({ message, code, details });

class SubmissionStateError extends Error {
  status: number;
  code: string;
  details: Record<string, unknown>;

  constructor(status: number, message: string, code: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "SubmissionStateError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const serializeProjectSpec = (project: {
  id: string;
  slug: string;
  title: string;
  description: string;
  problemStatement: string;
  learningObjectivesJson: Prisma.JsonValue;
  prerequisitesJson: Prisma.JsonValue;
  functionalRequirementsJson: Prisma.JsonValue;
  technicalRequirementsJson: Prisma.JsonValue;
  constraintsJson: Prisma.JsonValue;
  expectedDeliverablesJson: Prisma.JsonValue;
  evaluationRubricJson: Prisma.JsonValue;
  referenceResourcesJson: Prisma.JsonValue;
  submissionInstructions: string;
  stage: string;
  mode: string;
  status: string;
  isAiReviewPilot: boolean;
  requiresAutomatedTests: boolean;
  requiresGitHubActionsEvidence: boolean;
}) => ({
  id: project.id,
  slug: project.slug,
  title: project.title,
  description: project.description,
  problemStatement: project.problemStatement,
  learningObjectives: project.learningObjectivesJson,
  prerequisites: project.prerequisitesJson,
  functionalRequirements: project.functionalRequirementsJson,
  technicalRequirements: project.technicalRequirementsJson,
  constraints: project.constraintsJson,
  expectedDeliverables: project.expectedDeliverablesJson,
  evaluationRubric: project.evaluationRubricJson,
  referenceResources: project.referenceResourcesJson,
  submissionInstructions: project.submissionInstructions,
  stage: project.stage,
  mode: project.mode,
  status: project.status,
  isAiReviewPilot: project.isAiReviewPilot,
  requiresAutomatedTests: project.requiresAutomatedTests,
  requiresGitHubActionsEvidence: project.requiresGitHubActionsEvidence,
});

export const getMyProjects = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");

  try {
    const userPath = await prisma.userPath.findFirst({
      where: { userId, isActive: true },
      include: { path: { select: { id: true, title: true, ...pathNodesInclude } } },
    });
    if (!userPath) {
      return sendError(res, 404, "No active learning path found.", "ACTIVE_PATH_NOT_FOUND");
    }

    const nodes = toLearningNodes(userPath.path.pathNodes);
    const synced = await loadOrSyncUserPathProgress(userPath.id, userPath.path.id, nodes);

    return res.json({
      path: {
        id: userPath.path.id,
        title: userPath.path.title,
      },
      projects: synced.items.map((entry) => ({
        nodeId: entry.nodeId,
        projectId: entry.project.id,
        slug: entry.project.slug,
        title: entry.project.title,
        description: entry.project.description,
        stage: entry.project.stage,
        mode: entry.project.mode,
        order: entry.order,
        isProgressionRequirement: entry.isProgressionRequirement,
        isAiReviewPilot: entry.project.isAiReviewPilot,
        requiresAutomatedTests: entry.project.requiresAutomatedTests,
        requiresGitHubActionsEvidence: entry.project.requiresGitHubActionsEvidence,
        status: entry.status,
        unlocked: entry.unlocked,
        approvedAt: entry.approvedAt,
        latestSubmission: entry.latestSubmission,
      })),
    });
  } catch (error) {
    console.error("Failed to fetch learner projects:", error);
    return sendError(res, 500, "Could not fetch projects for your learning path.", "PROJECTS_FETCH_FAILED");
  }
};

export const getProjectDetail = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");
  const projectId = typeof req.params.projectId === "string" ? req.params.projectId.trim() : "";
  if (!isValidUuid(projectId)) return sendError(res, 400, "Valid Project ID is required.", "INVALID_PROJECT_ID");

  try {
    const userPath = await prisma.userPath.findFirst({
      where: { userId, isActive: true },
      include: { path: { select: { id: true, title: true, ...pathNodesInclude } } },
    });
    if (!userPath) {
      return sendError(res, 404, "No active learning path found.", "ACTIVE_PATH_NOT_FOUND");
    }

    const nodes = toLearningNodes(userPath.path.pathNodes);
    const synced = await loadOrSyncUserPathProgress(userPath.id, userPath.path.id, nodes);

    const entry = synced.items.find((item) => item.project.id === projectId);
    if (!entry) {
      return sendError(res, 404, "Project is not available on your active learning path.", "PROJECT_NOT_FOUND");
    }

    const [project, submissions, currentUser] = await Promise.all([
      prisma.project.findUniqueOrThrow({ where: { id: projectId } }),
      prisma.projectSubmission.findMany({
        where: { progressId: entry.progressId, userId },
        orderBy: { version: "desc" },
        select: {
          id: true,
          version: true,
          repositoryUrl: true,
          repoOwner: true,
          repoName: true,
          branchName: true,
          commitSha: true,
          repoVerificationStatus: true,
          repoMetadataJson: true,
          submittedGitHubLogin: true,
          authenticityStatus: true,
          authenticityRiskLevel: true,
          liveUrl: true,
          notes: true,
          status: true,
          decisionNote: true,
          submittedAt: true,
          reviewedAt: true,
        },
      }),
      prisma.user.findUnique({
        where: { id: userId },
        select: {
          githubId: true,
          githubLogin: true,
          githubAvatarUrl: true,
        },
      }),
    ]);

    return res.json({
      path: {
        id: userPath.path.id,
        title: userPath.path.title,
      },
      github: {
        connected: Boolean(currentUser?.githubId && currentUser?.githubLogin),
        login: currentUser?.githubLogin ?? null,
        avatarUrl: currentUser?.githubAvatarUrl ?? null,
        requireOAuthForSubmission: process.env.REQUIRE_GITHUB_OAUTH_FOR_SUBMISSION !== "false",
      },
      project: serializeProjectSpec(project),
      association: {
        nodeId: entry.nodeId,
        order: entry.order,
        stage: entry.project.stage,
        isProgressionRequirement: entry.isProgressionRequirement,
      },
      progress: {
        id: entry.progressId,
        status: entry.status,
        unlocked: entry.unlocked,
        approvedAt: entry.approvedAt,
        latestSubmissionId: entry.latestSubmission?.id ?? null,
      },
      submissions,
    });
  } catch (error) {
    console.error("Failed to fetch project detail:", error);
    return sendError(res, 500, "Could not load project details.", "PROJECT_DETAIL_FETCH_FAILED");
  }
};

export const submitProject = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");
  const projectId = typeof req.params.projectId === "string" ? req.params.projectId.trim() : "";
  if (!isValidUuid(projectId)) return sendError(res, 400, "Valid Project ID is required.", "INVALID_PROJECT_ID");

  const notes = typeof req.body?.notes === "string" ? req.body.notes.trim() : "";
  if (notes.length > 5000) {
    return sendError(res, 422, "Submission notes must be 5,000 characters or fewer.", "NOTES_TOO_LONG");
  }

  try {
    const userPath = await prisma.userPath.findFirst({
      where: { userId, isActive: true },
      include: { path: { select: { id: true, title: true, ...pathNodesInclude } } },
    });
    if (!userPath) {
      return sendError(res, 404, "No active learning path found.", "ACTIVE_PATH_NOT_FOUND");
    }

    const nodes = toLearningNodes(userPath.path.pathNodes);
    const synced = await loadOrSyncUserPathProgress(userPath.id, userPath.path.id, nodes);

    const entry = synced.items.find((item) => item.project.id === projectId);
    if (!entry) {
      return sendError(res, 404, "Project is not available on your active learning path.", "PROJECT_NOT_FOUND");
    }
    if (entry.status === "LOCKED") {
      return sendError(
        res,
        403,
        "Complete the prerequisite learning milestone before submitting this project.",
        "PROJECT_LOCKED",
      );
    }
    if (entry.status === "UNDER_REVIEW") {
      return sendError(
        res,
        409,
        "Your latest submission is currently under review. Wait for review feedback before resubmitting.",
        "SUBMISSION_UNDER_REVIEW",
      );
    }
    if (entry.status === "APPROVED") {
      return sendError(
        res,
        409,
        "This project is already approved.",
        "PROJECT_ALREADY_APPROVED",
      );
    }
    if (entry.latestSubmission && entry.latestSubmission.version >= MAX_SUBMISSIONS_PER_PROGRESS) {
      return sendError(
        res,
        429,
        `Maximum submission limit (${MAX_SUBMISSIONS_PER_PROGRESS}) reached for this project.`,
        "SUBMISSION_LIMIT_REACHED",
      );
    }
    if (
      (entry.status === "SUBMITTED" || entry.status === "RESUBMITTED")
      && entry.latestSubmission?.submittedAt
      && Date.now() - new Date(entry.latestSubmission.submittedAt).getTime() < SUBMISSION_COOLDOWN_MS
    ) {
      return sendError(
        res,
        429,
        "Please wait at least 60 seconds before overwriting a pending submission.",
        "SUBMISSION_RATE_LIMITED",
      );
    }

    const liveUrl = validateOptionalLiveUrl(req.body?.liveUrl);
    const parsedRepo = parsePublicGitHubRepoUrl(req.body?.repositoryUrl);

    const submitter = await prisma.user.findUnique({
      where: { id: userId },
      select: { githubId: true, githubLogin: true },
    });
    const requireGitHubOAuth = process.env.REQUIRE_GITHUB_OAUTH_FOR_SUBMISSION !== "false";

    if (requireGitHubOAuth && (!submitter?.githubId || !submitter?.githubLogin)) {
      return sendError(
        res,
        422,
        "Connect your GitHub account via OAuth before submitting a project repository.",
        "GITHUB_ACCOUNT_REQUIRED",
      );
    }

    if (
      submitter?.githubLogin
      && parsedRepo.owner.toLowerCase() !== submitter.githubLogin.toLowerCase()
    ) {
      return sendError(
        res,
        422,
        `Repository owner @${parsedRepo.owner} does not match your connected GitHub account @${submitter.githubLogin}.`,
        "REPO_OWNER_MISMATCH",
        {
          expectedOwner: submitter.githubLogin,
          receivedOwner: parsedRepo.owner,
        },
      );
    }

    const repoSnapshot = await verifyAndFetchGitHubRepoSnapshot(parsedRepo.canonicalUrl);
    const snapshotOwnerId = typeof repoSnapshot.metadata?.ownerId === "string" ? repoSnapshot.metadata.ownerId : null;
    if (
      submitter?.githubId
      && snapshotOwnerId
      && snapshotOwnerId !== submitter.githubId
    ) {
      return sendError(
        res,
        422,
        `Repository owner ID does not match your connected GitHub account (@${submitter.githubLogin}).`,
        "REPO_OWNER_MISMATCH",
        {
          expectedOwner: submitter.githubLogin,
          receivedOwner: parsedRepo.owner,
        },
      );
    }

    const created = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "UserProjectProgress" WHERE "id" = ${entry.progressId} FOR UPDATE`;

      if ("user" in tx && tx.user && typeof tx.user.findUnique === "function") {
        const latestSubmitter = await tx.user.findUnique({
          where: { id: userId },
          select: { githubId: true, githubLogin: true },
        });
        if (requireGitHubOAuth && (!latestSubmitter?.githubId || !latestSubmitter?.githubLogin)) {
          throw new SubmissionStateError(
            422,
            "Connect your GitHub account via OAuth before submitting a project repository.",
            "GITHUB_ACCOUNT_REQUIRED",
          );
        }
        if (
          latestSubmitter?.githubLogin
          && repoSnapshot.owner.toLowerCase() !== latestSubmitter.githubLogin.toLowerCase()
        ) {
          throw new SubmissionStateError(
            422,
            `Repository owner @${repoSnapshot.owner} does not match your connected GitHub account @${latestSubmitter.githubLogin}.`,
            "REPO_OWNER_MISMATCH",
          );
        }
        if (latestSubmitter?.githubId && snapshotOwnerId && snapshotOwnerId !== latestSubmitter.githubId) {
          throw new SubmissionStateError(
            422,
            `Repository owner ID does not match your connected GitHub account (@${latestSubmitter.githubLogin}).`,
            "REPO_OWNER_MISMATCH",
          );
        }
      }

      const currentProgress = await tx.userProjectProgress.findUniqueOrThrow({
        where: { id: entry.progressId },
        include: {
          submissions: {
            orderBy: { version: "desc" },
            take: 1,
            select: { version: true, submittedAt: true },
          },
        },
      });
      if (currentProgress.status === "LOCKED") {
        throw new SubmissionStateError(
          403,
          "Complete the prerequisite learning milestone before submitting this project.",
          "PROJECT_LOCKED",
        );
      }
      if (currentProgress.status === "UNDER_REVIEW") {
        throw new SubmissionStateError(
          409,
          "Your latest submission is currently under review. Wait for review feedback before resubmitting.",
          "SUBMISSION_UNDER_REVIEW",
        );
      }
      if (currentProgress.status === "APPROVED") {
        throw new SubmissionStateError(
          409,
          "This project is already approved.",
          "PROJECT_ALREADY_APPROVED",
        );
      }

      const latestVersion = currentProgress.submissions[0];
      if ((latestVersion?.version ?? 0) >= MAX_SUBMISSIONS_PER_PROGRESS) {
        throw new SubmissionStateError(
          429,
          `Maximum submission limit (${MAX_SUBMISSIONS_PER_PROGRESS}) reached for this project.`,
          "SUBMISSION_LIMIT_REACHED",
        );
      }
      if (
        (currentProgress.status === "SUBMITTED" || currentProgress.status === "RESUBMITTED")
        && latestVersion?.submittedAt
        && Date.now() - latestVersion.submittedAt.getTime() < SUBMISSION_COOLDOWN_MS
      ) {
        throw new SubmissionStateError(
          429,
          "Please wait at least 60 seconds before overwriting a pending submission.",
          "SUBMISSION_RATE_LIMITED",
        );
      }

      const nextVersion = (latestVersion?.version ?? 0) + 1;
      const nextStatus = nextVersion === 1 ? "SUBMITTED" : "RESUBMITTED";
      const aiReviewStatus: AiReviewStatus = !entry.project.isAiReviewPilot
        ? "NOT_REQUIRED"
        : repoSnapshot.verificationStatus !== "VERIFIED" || !repoSnapshot.commitSha
          ? "SKIPPED_UNVERIFIED"
          : "QUEUED";
      const authenticityStatus: AuthenticityStatus =
        repoSnapshot.verificationStatus === "VERIFIED" && repoSnapshot.commitSha
          ? "QUEUED"
          : "NOT_CHECKED";

      const submission = await tx.projectSubmission.create({
        data: {
          userId,
          userPathId: userPath.id,
          nodeId: entry.nodeId,
          projectId,
          progressId: currentProgress.id,
          version: nextVersion,
          repositoryUrl: repoSnapshot.canonicalUrl,
          repoOwner: repoSnapshot.owner,
          repoName: repoSnapshot.repo,
          branchName: repoSnapshot.branchName,
          commitSha: repoSnapshot.commitSha,
          repoVerificationStatus: repoSnapshot.verificationStatus,
          repoMetadataJson: inputJson(repoSnapshot.metadata),
          submittedGitHubLogin: submitter?.githubLogin ?? null,
          authenticityStatus,
          aiReviewStatus,
          liveUrl,
          notes: notes || null,
          status: nextStatus,
        },
        select: {
          id: true,
          userId: true,
          userPathId: true,
          nodeId: true,
          projectId: true,
          progressId: true,
          version: true,
          repositoryUrl: true,
          repoOwner: true,
          repoName: true,
          branchName: true,
          commitSha: true,
          repoVerificationStatus: true,
          repoMetadataJson: true,
          submittedGitHubLogin: true,
          authenticityStatus: true,
          authenticityRiskLevel: true,
          liveUrl: true,
          notes: true,
          status: true,
          decisionNote: true,
          reviewedById: true,
          reviewedAt: true,
          submittedAt: true,
          updatedAt: true,
        },
      });

      await tx.userProjectProgress.update({
        where: { id: currentProgress.id },
        data: {
          status: nextStatus,
          latestSubmissionId: submission.id,
        },
      });

      let hasQueuedJobs = false;
      if (authenticityStatus === "QUEUED" && repoSnapshot.commitSha) {
        await enqueueProjectAuthenticityCheck(tx, {
          submissionId: submission.id,
          projectId,
          commitSha: repoSnapshot.commitSha,
        });
        hasQueuedJobs = true;
      }

      if (aiReviewStatus === "QUEUED" && repoSnapshot.commitSha) {
        await enqueueProjectAiReview(tx, {
          submissionId: submission.id,
          projectId,
          commitSha: repoSnapshot.commitSha,
        });
        hasQueuedJobs = true;
      }

      return { submission, hasQueuedJobs };
    });

    if (created.hasQueuedJobs) {
      triggerOutboxProcessing();
    }

    return res.status(201).json({
      submission: created.submission,
      progressStatus: created.submission.status,
    });
  } catch (error: unknown) {
    if (error instanceof GitHubRepoValidationError) {
      return sendError(res, error.status, error.message, error.code, error.details);
    }
    if (error instanceof SubmissionStateError) {
      return sendError(res, error.status, error.message, error.code, error.details);
    }
    if (error instanceof ProjectValidationError) {
      return sendError(res, 422, error.message, error.code, error.details);
    }
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return sendError(
        res,
        409,
        "A concurrent submission is already being processed. Please try again.",
        "SUBMISSION_CONFLICT",
      );
    }
    console.error("Failed to submit project:", error);
    return sendError(res, 500, "Could not save your project submission.", "PROJECT_SUBMISSION_FAILED");
  }
};
