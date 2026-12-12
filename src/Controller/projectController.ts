import { Request, Response } from "express";
import { Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/prisma";
import { pathNodesInclude, toLearningNodes } from "../services/pathNodeLibraryService";
import { loadOrSyncUserPathProgress } from "../services/projectProgressionService";
import {
  GitHubRepoValidationError,
  verifyAndFetchGitHubRepoSnapshot,
} from "../services/githubRepoService";
import {
  isValidUuid,
  ProjectValidationError,
  validateOptionalLiveUrl,
} from "../services/projectValidationService";

const MAX_SUBMISSIONS_PER_PROGRESS = 20;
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

    const nodeMap = new Map(synced.nodeProgress.map((item) => [item.nodeId, item]));
    return res.json({
      path: {
        id: userPath.path.id,
        title: userPath.path.title,
      },
      projects: synced.items.map((entry) => {
        const linkedNode = entry.pathProject.nodeId ? nodeMap.get(entry.pathProject.nodeId) ?? null : null;
        return {
          pathProjectId: entry.pathProject.id,
          projectId: entry.pathProject.projectId,
          slug: entry.pathProject.project.slug,
          title: entry.pathProject.project.title,
          description: entry.pathProject.project.description,
          stage: entry.pathProject.project.stage,
          mode: entry.pathProject.project.mode,
          nodeId: entry.pathProject.nodeId,
          nodeTitle: entry.pathProject.node?.title ?? linkedNode?.nodeTitle ?? null,
          nodeStatus: linkedNode?.status ?? null,
          order: entry.pathProject.order,
          isProgressionRequirement: entry.pathProject.isProgressionRequirement,
          requireNodeAssessmentBeforeSubmit: entry.pathProject.requireNodeAssessmentBeforeSubmit,
          isAiReviewPilot: entry.pathProject.project.isAiReviewPilot,
          requiresGitHubActionsEvidence: entry.pathProject.project.requiresGitHubActionsEvidence,
          status: entry.status,
          unlocked: entry.unlocked,
          approvedAt: entry.approvedAt,
          latestSubmission: entry.latestSubmission,
        };
      }),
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

    const entry = synced.items.find((item) => item.pathProject.projectId === projectId);
    if (!entry) {
      return sendError(res, 404, "Project is not available on your active learning path.", "PROJECT_NOT_FOUND");
    }

    const [project, submissions] = await Promise.all([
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
          liveUrl: true,
          notes: true,
          status: true,
          decisionNote: true,
          submittedAt: true,
          reviewedAt: true,
        },
      }),
    ]);

    const linkedNode = entry.pathProject.nodeId
      ? synced.nodeProgress.find((node) => node.nodeId === entry.pathProject.nodeId) ?? null
      : null;

    return res.json({
      path: {
        id: userPath.path.id,
        title: userPath.path.title,
      },
      project: serializeProjectSpec(project),
      association: {
        pathProjectId: entry.pathProject.id,
        nodeId: entry.pathProject.nodeId,
        nodeTitle: entry.pathProject.node?.title ?? linkedNode?.nodeTitle ?? null,
        nodeStatus: linkedNode?.status ?? null,
        order: entry.pathProject.order,
        stage: entry.pathProject.project.stage,
        isProgressionRequirement: entry.pathProject.isProgressionRequirement,
        requireNodeAssessmentBeforeSubmit: entry.pathProject.requireNodeAssessmentBeforeSubmit,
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

    const entry = synced.items.find((item) => item.pathProject.projectId === projectId);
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
    const repoSnapshot = await verifyAndFetchGitHubRepoSnapshot(req.body?.repositoryUrl);

    const created = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "UserProjectProgress" WHERE "id" = ${entry.progressId} FOR UPDATE`;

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

      const submission = await tx.projectSubmission.create({
        data: {
          userId,
          userPathId: userPath.id,
          pathProjectId: entry.pathProject.id,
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
          liveUrl,
          notes: notes || null,
          status: nextStatus,
        },
      });

      await tx.userProjectProgress.update({
        where: { id: currentProgress.id },
        data: {
          status: nextStatus,
          latestSubmissionId: submission.id,
        },
      });

      return submission;
    });

    return res.status(201).json({
      submission: created,
      progressStatus: created.status,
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
