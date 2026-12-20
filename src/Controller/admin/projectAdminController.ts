import { Request, Response } from "express";
import { AiReviewStatus, AuthenticityRiskLevel, Prisma, ProjectStage, ProjectStatus, ProjectSubmissionStatus } from "../../generated/prisma/client";
import { prisma } from "../../lib/prisma";
import { enqueueProjectAiReview } from "../../services/aiCodeReview/projectAiReviewService";
import { enqueueProjectAuthenticityCheck } from "../../services/repoAuthenticity/projectAuthenticityService";
import { createNotificationWithOutbox } from "../../services/notificationService";
import { triggerOutboxProcessing } from "../../services/outboxRunner";
import { getPeerContextByUserPathId, PeerUnavailableError, recordProgressPeerEffects } from "../../services/peerService";
import { advanceProgressionAfterProjectApproval } from "../../services/projectProgressionService";
import {
  isValidUuid,
  normalizeProjectInput,
  normalizeSupportedStage,
  PROJECT_STATUSES,
  ProjectValidationError,
} from "../../services/projectValidationService";
import { broadcastToRole, broadcastToUser } from "../../services/sseHub";

const inputJson = (value: unknown) => value as Prisma.InputJsonValue;

const sendError = (
  res: Response,
  status: number,
  message: string,
  code: string,
  details: unknown = {},
) => res.status(status).json({ message, code, details });

const REVIEW_DECISIONS = new Set<ProjectSubmissionStatus>(["UNDER_REVIEW", "CHANGES_REQUESTED", "APPROVED"]);

class ReviewStateError extends Error {
  status: number;
  code: string;
  details: Record<string, unknown>;

  constructor(status: number, message: string, code: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "ReviewStateError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const serializeAdminProject = (project: {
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
  stage: ProjectStage;
  mode: string;
  status: ProjectStatus;
  roleId: string | null;
  role?: { id: string; title: string } | null;
  isAiReviewPilot: boolean;
  requiresAutomatedTests: boolean;
  requiresGitHubActionsEvidence: boolean;
  createdAt: Date;
  updatedAt: Date;
  _count?: { submissions: number };
  learningNodes?: Array<{
    id: string;
    pathLinks: Array<{
      pathId: string;
      order: number;
      isProgressionRequirement: boolean;
      path: { id: string; title: string };
    }>;
  }>;
}) => {
  const pathLinks = project.learningNodes
    ? project.learningNodes.flatMap((node) =>
        node.pathLinks.map((link) => ({
          nodeId: node.id,
          pathId: link.pathId,
          order: link.order,
          stage: project.stage,
          isProgressionRequirement: link.isProgressionRequirement,
          path: link.path,
        })),
      )
    : undefined;

  return {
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
    roleId: project.roleId,
    ...(project.role !== undefined ? { role: project.role } : {}),
    isAiReviewPilot: project.isAiReviewPilot,
    requiresAutomatedTests: project.requiresAutomatedTests,
    requiresGitHubActionsEvidence: project.requiresGitHubActionsEvidence,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    ...(project._count || pathLinks
      ? {
          counts: {
            pathLinks: pathLinks ? pathLinks.length : 0,
            submissions: project._count?.submissions ?? 0,
          },
        }
      : {}),
    ...(pathLinks ? { pathLinks } : {}),
  };
};

const pagination = (req: Request) => {
  const requestedPage = Number(req.query.page ?? 1);
  const requestedLimit = Number(req.query.limit ?? 50);
  return {
    page: Number.isFinite(requestedPage) ? Math.max(1, Math.trunc(requestedPage)) : 1,
    limit: Number.isFinite(requestedLimit) ? Math.min(100, Math.max(1, Math.trunc(requestedLimit))) : 50,
  };
};

const paginateMeta = (total: number, page: number, limit: number) => ({
  page,
  limit,
  total,
  totalPages: Math.ceil(total / limit),
});

export const listProjects = async (req: Request, res: Response) => {
  try {
    const rawStage = typeof req.query.stage === "string" ? req.query.stage.trim() : "";
    const rawStatus = typeof req.query.status === "string" ? req.query.status.trim().toUpperCase() : "";
    const rawRoleId = typeof req.query.roleId === "string" ? req.query.roleId.trim() : "";
    const includeShared = req.query.includeShared === "true";
    const { page, limit } = pagination(req);

    const stage = rawStage ? normalizeSupportedStage(rawStage) : undefined;
    if (rawStatus && !PROJECT_STATUSES.has(rawStatus as ProjectStatus)) {
      return sendError(res, 422, "Invalid project status filter.", "INVALID_PROJECT_STATUS");
    }
    if (rawRoleId && rawRoleId !== "SHARED" && !isValidUuid(rawRoleId)) {
      return sendError(res, 400, "Valid Role ID filter is required.", "INVALID_ROLE_ID");
    }

    const roleWhere: Prisma.ProjectWhereInput = rawRoleId === "SHARED"
      ? { roleId: null }
      : rawRoleId
        ? includeShared
          ? { OR: [{ roleId: rawRoleId }, { roleId: null }] }
          : { roleId: rawRoleId }
        : {};

    const where: Prisma.ProjectWhereInput = {
      ...(stage ? { stage } : {}),
      ...(rawStatus ? { status: rawStatus as ProjectStatus } : {}),
      ...roleWhere,
    };

    const [total, projects] = await Promise.all([
      prisma.project.count({ where }),
      prisma.project.findMany({
        where,
        orderBy: [{ stage: "asc" }, { createdAt: "asc" }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          role: { select: { id: true, title: true } },
          _count: { select: { submissions: true } },
          learningNodes: {
            select: {
              id: true,
              pathLinks: {
                orderBy: { order: "asc" },
                select: {
                  pathId: true,
                  order: true,
                  isProgressionRequirement: true,
                  path: { select: { id: true, title: true } },
                },
              },
            },
          },
        },
      }),
    ]);

    return res.json({
      items: projects.map(serializeAdminProject),
      pagination: paginateMeta(total, page, limit),
    });
  } catch (error: unknown) {
    if (error instanceof ProjectValidationError) {
      return sendError(res, 422, error.message, error.code, error.details);
    }
    console.error("Failed to list projects:", error);
    return sendError(res, 500, "Could not fetch projects.", "PROJECTS_FETCH_FAILED");
  }
};

export const getProjectById = async (req: Request, res: Response) => {
  const id = typeof req.params.id === "string" ? req.params.id.trim() : "";
  if (!isValidUuid(id)) return sendError(res, 400, "Valid Project ID is required.", "INVALID_PROJECT_ID");

  try {
    const project = await prisma.project.findUnique({
      where: { id },
      include: {
        role: { select: { id: true, title: true } },
        _count: { select: { submissions: true } },
        learningNodes: {
          select: {
            id: true,
            pathLinks: {
              orderBy: { order: "asc" },
              select: {
                pathId: true,
                order: true,
                isProgressionRequirement: true,
                path: { select: { id: true, title: true } },
              },
            },
          },
        },
      },
    });
    if (!project) return sendError(res, 404, "Project not found.", "PROJECT_NOT_FOUND");
    return res.json(serializeAdminProject(project));
  } catch (error) {
    console.error("Failed to load project:", error);
    return sendError(res, 500, "Could not load project.", "PROJECT_FETCH_FAILED");
  }
};

export const createProject = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");

  try {
    const input = normalizeProjectInput(req.body);
    if (input.roleId) {
      const role = await prisma.role.findUnique({ where: { id: input.roleId }, select: { id: true } });
      if (!role) return sendError(res, 404, "Selected role was not found.", "ROLE_NOT_FOUND");
    }

    const created = await prisma.project.create({
      data: {
        slug: input.slug,
        title: input.title,
        description: input.description,
        problemStatement: input.problemStatement,
        learningObjectivesJson: inputJson(input.learningObjectives),
        prerequisitesJson: inputJson(input.prerequisites),
        functionalRequirementsJson: inputJson(input.functionalRequirements),
        technicalRequirementsJson: inputJson(input.technicalRequirements),
        constraintsJson: inputJson(input.constraints),
        expectedDeliverablesJson: inputJson(input.expectedDeliverables),
        evaluationRubricJson: inputJson(input.evaluationRubric),
        referenceResourcesJson: inputJson(input.referenceResources),
        submissionInstructions: input.submissionInstructions,
        stage: input.stage,
        mode: input.mode,
        status: input.status,
        roleId: input.roleId,
        isAiReviewPilot: input.isAiReviewPilot,
        requiresAutomatedTests: input.requiresAutomatedTests,
        requiresGitHubActionsEvidence: input.requiresGitHubActionsEvidence,
        createdById: userId,
      },
      include: { role: { select: { id: true, title: true } } },
    });
    return res.status(201).json(serializeAdminProject(created));
  } catch (error: unknown) {
    if (error instanceof ProjectValidationError) {
      return sendError(res, 422, error.message, error.code, error.details);
    }
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return sendError(res, 409, "A project with this slug already exists.", "PROJECT_SLUG_CONFLICT");
    }
    console.error("Failed to create project:", error);
    return sendError(res, 500, "Could not create project.", "PROJECT_CREATE_FAILED");
  }
};

export const updateProject = async (req: Request, res: Response) => {
  const id = typeof req.params.id === "string" ? req.params.id.trim() : "";
  if (!isValidUuid(id)) return sendError(res, 400, "Valid Project ID is required.", "INVALID_PROJECT_ID");

  try {
    const existing = await prisma.project.findUnique({ where: { id } });
    if (!existing) return sendError(res, 404, "Project not found.", "PROJECT_NOT_FOUND");

    const input = normalizeProjectInput(req.body);
    if (input.roleId) {
      const role = await prisma.role.findUnique({ where: { id: input.roleId }, select: { id: true } });
      if (!role) return sendError(res, 404, "Selected role was not found.", "ROLE_NOT_FOUND");
    }

    if (existing.stage !== input.stage) {
      const linkCount = await prisma.pathNode.count({ where: { node: { projectId: id } } });
      if (linkCount > 0) {
        return sendError(
          res,
          409,
          "Cannot change stage while this project is placed in one or more learning paths.",
          "PROJECT_STAGE_IN_USE",
          { linkCount },
        );
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const saved = await tx.project.update({
        where: { id },
        data: {
          slug: input.slug,
          title: input.title,
          description: input.description,
          problemStatement: input.problemStatement,
          learningObjectivesJson: inputJson(input.learningObjectives),
          prerequisitesJson: inputJson(input.prerequisites),
          functionalRequirementsJson: inputJson(input.functionalRequirements),
          technicalRequirementsJson: inputJson(input.technicalRequirements),
          constraintsJson: inputJson(input.constraints),
          expectedDeliverablesJson: inputJson(input.expectedDeliverables),
          evaluationRubricJson: inputJson(input.evaluationRubric),
          referenceResourcesJson: inputJson(input.referenceResources),
          submissionInstructions: input.submissionInstructions,
          stage: input.stage,
          mode: input.mode,
          status: input.status,
          roleId: input.roleId,
          isAiReviewPilot: input.isAiReviewPilot,
          requiresAutomatedTests: input.requiresAutomatedTests,
          requiresGitHubActionsEvidence: input.requiresGitHubActionsEvidence,
        },
        include: { role: { select: { id: true, title: true } } },
      });

      if (existing.title !== input.title) {
        await tx.learningNode.updateMany({
          where: { projectId: id, nodeType: "PROJECT" },
          data: { title: input.title },
        });
      }

      return saved;
    });

    return res.json(serializeAdminProject(updated));
  } catch (error: unknown) {
    if (error instanceof ProjectValidationError) {
      return sendError(res, 422, error.message, error.code, error.details);
    }
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return sendError(res, 409, "A project with this slug already exists.", "PROJECT_SLUG_CONFLICT");
    }
    console.error("Failed to update project:", error);
    return sendError(res, 500, "Could not update project.", "PROJECT_UPDATE_FAILED");
  }
};

export const deleteProject = async (req: Request, res: Response) => {
  const id = typeof req.params.id === "string" ? req.params.id.trim() : "";
  if (!isValidUuid(id)) return sendError(res, 400, "Valid Project ID is required.", "INVALID_PROJECT_ID");

  try {
    const [linkCount, submissionCount] = await Promise.all([
      prisma.pathNode.count({ where: { node: { projectId: id } } }),
      prisma.projectSubmission.count({ where: { projectId: id } }),
    ]);
    if (linkCount > 0 || submissionCount > 0) {
      return sendError(
        res,
        409,
        "Projects placed in learning paths or with submissions cannot be deleted. Archive the project instead.",
        "PROJECT_IN_USE",
        { linkCount, submissionCount },
      );
    }
    await prisma.$transaction(async (tx) => {
      await tx.learningNode.deleteMany({ where: { projectId: id, nodeType: "PROJECT" } });
      await tx.project.delete({ where: { id } });
    });
    return res.status(204).send();
  } catch (error: unknown) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2025") {
      return sendError(res, 404, "Project not found.", "PROJECT_NOT_FOUND");
    }
    console.error("Failed to delete project:", error);
    return sendError(res, 500, "Could not delete project.", "PROJECT_DELETE_FAILED");
  }
};

export const listProjectSubmissions = async (req: Request, res: Response) => {
  try {
    const status = typeof req.query.status === "string" ? req.query.status.trim().toUpperCase() : "";
    const aiReviewStatus = typeof req.query.aiReviewStatus === "string" ? req.query.aiReviewStatus.trim().toUpperCase() : "";
    const authenticityRiskLevel = typeof req.query.authenticityRiskLevel === "string" ? req.query.authenticityRiskLevel.trim().toUpperCase() : "";
    const projectId = typeof req.query.projectId === "string" ? req.query.projectId.trim() : "";
    const pathId = typeof req.query.pathId === "string" ? req.query.pathId.trim() : "";
    const { page, limit } = pagination(req);

    if (projectId && !isValidUuid(projectId)) {
      return sendError(res, 400, "Valid Project ID filter is required.", "INVALID_PROJECT_ID");
    }
    if (pathId && !isValidUuid(pathId)) {
      return sendError(res, 400, "Valid Path ID filter is required.", "INVALID_PATH_ID");
    }

    const allowedStatuses = new Set<ProjectSubmissionStatus>([
      "SUBMITTED",
      "UNDER_REVIEW",
      "CHANGES_REQUESTED",
      "RESUBMITTED",
      "APPROVED",
    ]);
    if (status && !allowedStatuses.has(status as ProjectSubmissionStatus)) {
      return sendError(res, 422, "Invalid submission status filter.", "INVALID_SUBMISSION_STATUS");
    }

    const allowedAiStatuses = new Set<AiReviewStatus>([
      "NOT_REQUIRED",
      "SKIPPED_UNVERIFIED",
      "QUEUED",
      "PROCESSING",
      "COMPLETED",
      "FAILED",
    ]);
    if (aiReviewStatus && !allowedAiStatuses.has(aiReviewStatus as AiReviewStatus)) {
      return sendError(res, 422, "Invalid AI review status filter.", "INVALID_AI_REVIEW_STATUS");
    }

    const allowedRiskLevels = new Set<AuthenticityRiskLevel>(["LOW", "MEDIUM", "HIGH"]);
    if (authenticityRiskLevel && !allowedRiskLevels.has(authenticityRiskLevel as AuthenticityRiskLevel)) {
      return sendError(res, 422, "Invalid authenticity risk filter.", "INVALID_AUTHENTICITY_RISK_LEVEL");
    }

    const where = {
      ...(status ? { status: status as ProjectSubmissionStatus } : {}),
      ...(aiReviewStatus ? { aiReviewStatus: aiReviewStatus as AiReviewStatus } : {}),
      ...(authenticityRiskLevel ? { authenticityRiskLevel: authenticityRiskLevel as AuthenticityRiskLevel } : {}),
      ...(projectId ? { projectId } : {}),
      ...(pathId ? { userPath: { pathId } } : {}),
    };

    const [total, submissions] = await Promise.all([
      prisma.projectSubmission.count({ where }),
      prisma.projectSubmission.findMany({
        where,
        orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          user: {
            select: {
              id: true,
              email: true,
              studentProfile: { select: { firstName: true, lastName: true, username: true } },
            },
          },
          project: {
            select: {
              id: true,
              title: true,
              stage: true,
              isAiReviewPilot: true,
              requiresAutomatedTests: true,
              requiresGitHubActionsEvidence: true,
            },
          },
          userPath: {
            select: {
              path: { select: { id: true, title: true } },
            },
          },
          node: { select: { id: true, title: true } },
          progress: { select: { latestSubmissionId: true } },
        },
      }),
    ]);

    return res.json({
      items: submissions.map((item) => ({
        id: item.id,
        version: item.version,
        isLatest: item.progress.latestSubmissionId === item.id,
        repositoryUrl: item.repositoryUrl,
        repoOwner: item.repoOwner,
        repoName: item.repoName,
        branchName: item.branchName,
        commitSha: item.commitSha,
        repoVerificationStatus: item.repoVerificationStatus,
        submittedGitHubLogin: item.submittedGitHubLogin,
        authenticityStatus: item.authenticityStatus,
        authenticityRiskLevel: item.authenticityRiskLevel,
        authenticityReportJson: item.authenticityReportJson,
        authenticityError: item.authenticityError,
        authenticityCheckedAt: item.authenticityCheckedAt,
        aiReviewStatus: item.aiReviewStatus,
        aiReviewVerdict: item.aiReviewVerdict,
        aiReviewJson: item.aiReviewJson,
        aiReviewError: item.aiReviewError,
        aiReviewedAt: item.aiReviewedAt,
        liveUrl: item.liveUrl,
        notes: item.notes,
        status: item.status,
        decisionNote: item.decisionNote,
        submittedAt: item.submittedAt,
        reviewedAt: item.reviewedAt,
        student: {
          id: item.user.id,
          email: item.user.email,
          name: [item.user.studentProfile?.firstName, item.user.studentProfile?.lastName]
            .filter(Boolean)
            .join(" ")
            .trim() || item.user.studentProfile?.username || item.user.email,
        },
        project: item.project,
        path: item.userPath.path,
        nodeId: item.nodeId,
      })),
      pagination: paginateMeta(total, page, limit),
    });
  } catch (error) {
    console.error("Failed to list project submissions:", error);
    return sendError(res, 500, "Could not load project submissions.", "SUBMISSIONS_FETCH_FAILED");
  }
};

export const retryProjectSubmissionAiReview = async (req: Request, res: Response) => {
  const adminId = req.user?.sub;
  if (!adminId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");
  const submissionId = typeof req.params.submissionId === "string" ? req.params.submissionId.trim() : "";
  if (!isValidUuid(submissionId)) return sendError(res, 400, "Valid Submission ID is required.", "INVALID_SUBMISSION_ID");

  try {
    const queued = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT upp."id"
        FROM "UserProjectProgress" upp
        INNER JOIN "ProjectSubmission" ps ON ps."progressId" = upp."id"
        WHERE ps."id" = ${submissionId}
        FOR UPDATE OF upp
      `;

      const submission = await tx.projectSubmission.findUnique({
        where: { id: submissionId },
        include: {
          progress: { select: { latestSubmissionId: true, status: true } },
          project: { select: { id: true, isAiReviewPilot: true } },
        },
      });
      if (!submission) {
        throw new ReviewStateError(404, "Submission not found.", "SUBMISSION_NOT_FOUND");
      }
      if (submission.progress.latestSubmissionId !== submission.id) {
        throw new ReviewStateError(409, "Only the latest submission version can run AI review.", "STALE_SUBMISSION");
      }
      if (submission.status === "APPROVED" || submission.progress.status === "APPROVED") {
        throw new ReviewStateError(409, "Approved submissions cannot trigger AI review.", "SUBMISSION_ALREADY_APPROVED");
      }
      if (!submission.project.isAiReviewPilot) {
        throw new ReviewStateError(422, "AI code reviewer is not enabled for this project.", "AI_REVIEW_NOT_ENABLED");
      }
      if (submission.repoVerificationStatus !== "VERIFIED" || !submission.commitSha) {
        throw new ReviewStateError(
          422,
          "Only submissions that passed Git verification with a valid commit SHA can run AI review.",
          "GIT_VERIFICATION_REQUIRED",
        );
      }
      if (submission.aiReviewStatus === "QUEUED" || submission.aiReviewStatus === "PROCESSING") {
        throw new ReviewStateError(409, "AI review is already queued or in progress for this submission.", "AI_REVIEW_ALREADY_ACTIVE");
      }

      await tx.projectSubmission.update({
        where: { id: submission.id },
        data: {
          aiReviewStatus: "QUEUED",
          aiReviewError: null,
        },
      });

      await enqueueProjectAiReview(tx, {
        submissionId: submission.id,
        projectId: submission.projectId,
        commitSha: submission.commitSha,
      });

      return { submissionId: submission.id, aiReviewStatus: "QUEUED" as const };
    });

    triggerOutboxProcessing();
    return res.status(202).json(queued);
  } catch (error) {
    if (error instanceof ReviewStateError) {
      return sendError(res, error.status, error.message, error.code, error.details);
    }
    console.error("Failed to queue AI review retry:", error);
    return sendError(res, 500, "Could not queue AI code review.", "AI_REVIEW_QUEUE_FAILED");
  }
};

export const retryProjectSubmissionAuthenticity = async (req: Request, res: Response) => {
  const adminId = req.user?.sub;
  if (!adminId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");
  const submissionId = typeof req.params.submissionId === "string" ? req.params.submissionId.trim() : "";
  if (!isValidUuid(submissionId)) return sendError(res, 400, "Valid Submission ID is required.", "INVALID_SUBMISSION_ID");

  try {
    const queued = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT upp."id"
        FROM "UserProjectProgress" upp
        INNER JOIN "ProjectSubmission" ps ON ps."progressId" = upp."id"
        WHERE ps."id" = ${submissionId}
        FOR UPDATE OF upp
      `;

      const submission = await tx.projectSubmission.findUnique({
        where: { id: submissionId },
        include: {
          progress: { select: { latestSubmissionId: true, status: true } },
        },
      });
      if (!submission) {
        throw new ReviewStateError(404, "Submission not found.", "SUBMISSION_NOT_FOUND");
      }
      if (submission.progress.latestSubmissionId !== submission.id) {
        throw new ReviewStateError(409, "Only the latest submission version can run authenticity verification.", "STALE_SUBMISSION");
      }
      if (submission.status === "APPROVED" || submission.progress.status === "APPROVED") {
        throw new ReviewStateError(409, "Approved submissions cannot trigger authenticity verification.", "SUBMISSION_ALREADY_APPROVED");
      }
      if (submission.repoVerificationStatus !== "VERIFIED" || !submission.commitSha) {
        throw new ReviewStateError(
          422,
          "Only submissions that passed Git verification with a valid commit SHA can run authenticity verification.",
          "GIT_VERIFICATION_REQUIRED",
        );
      }
      if (submission.authenticityStatus === "QUEUED" || submission.authenticityStatus === "PROCESSING") {
        throw new ReviewStateError(
          409,
          "Authenticity verification is already queued or in progress for this submission.",
          "AUTHENTICITY_CHECK_ALREADY_ACTIVE",
        );
      }

      await tx.projectSubmission.update({
        where: { id: submission.id },
        data: {
          authenticityStatus: "QUEUED",
          authenticityError: null,
        },
      });

      await enqueueProjectAuthenticityCheck(tx, {
        submissionId: submission.id,
        projectId: submission.projectId,
        commitSha: submission.commitSha,
      });

      return { submissionId: submission.id, authenticityStatus: "QUEUED" as const };
    });

    triggerOutboxProcessing();
    return res.status(202).json(queued);
  } catch (error) {
    if (error instanceof ReviewStateError) {
      return sendError(res, error.status, error.message, error.code, error.details);
    }
    console.error("Failed to queue authenticity check retry:", error);
    return sendError(res, 500, "Could not queue authenticity verification.", "AUTHENTICITY_QUEUE_FAILED");
  }
};

export const reviewProjectSubmission = async (req: Request, res: Response) => {
  const adminId = req.user?.sub;
  if (!adminId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");
  const submissionId = typeof req.params.submissionId === "string" ? req.params.submissionId.trim() : "";
  if (!isValidUuid(submissionId)) return sendError(res, 400, "Valid Submission ID is required.", "INVALID_SUBMISSION_ID");

  const decision = typeof req.body?.status === "string" ? req.body.status.trim().toUpperCase() as ProjectSubmissionStatus : null;
  if (!decision || !REVIEW_DECISIONS.has(decision)) {
    return sendError(
      res,
      422,
      "Review status must be UNDER_REVIEW, CHANGES_REQUESTED, or APPROVED.",
      "INVALID_REVIEW_STATUS",
    );
  }
  const decisionNote = typeof req.body?.decisionNote === "string" ? req.body.decisionNote.trim() : "";
  if (decision === "CHANGES_REQUESTED" && !decisionNote) {
    return sendError(
      res,
      422,
      "Feedback note is required when requesting changes.",
      "FEEDBACK_REQUIRED",
    );
  }
  if (decisionNote.length > 5000) {
    return sendError(res, 422, "Decision note must be 5,000 characters or fewer.", "FEEDBACK_TOO_LONG");
  }

  try {
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT upp."id"
        FROM "UserProjectProgress" upp
        INNER JOIN "ProjectSubmission" ps ON ps."progressId" = upp."id"
        WHERE ps."id" = ${submissionId}
        FOR UPDATE OF upp
      `;

      const submission = await tx.projectSubmission.findUnique({
        where: { id: submissionId },
        include: {
          progress: true,
          project: { select: { id: true, title: true } },
          userPath: { include: { path: { select: { id: true, roleId: true } }, nodes: true } },
        },
      });
      if (!submission) {
        throw new ReviewStateError(404, "Submission not found.", "SUBMISSION_NOT_FOUND");
      }
      if (submission.progress.latestSubmissionId !== submission.id) {
        throw new ReviewStateError(409, "Only the latest submission version can be reviewed.", "STALE_SUBMISSION");
      }
      if (submission.status === "APPROVED" || submission.progress.status === "APPROVED") {
        throw new ReviewStateError(409, "An approved submission cannot be modified.", "SUBMISSION_ALREADY_APPROVED");
      }

      const now = new Date();
      const nextDecisionNote =
        decision === "UNDER_REVIEW" && !decisionNote
          ? submission.decisionNote
          : decisionNote || null;
      const updatedSubmissions = await tx.projectSubmission.updateMany({
        where: {
          id: submission.id,
          status: { not: "APPROVED" },
        },
        data: {
          status: decision,
          decisionNote: nextDecisionNote,
          reviewedById: adminId,
          reviewedAt: now,
        },
      });
      if (updatedSubmissions.count === 0) {
        throw new ReviewStateError(409, "An approved submission cannot be modified.", "SUBMISSION_ALREADY_APPROVED");
      }

      const updatedProgress = await tx.userProjectProgress.updateMany({
        where: {
          id: submission.progressId,
          latestSubmissionId: submission.id,
          status: { not: "APPROVED" },
        },
        data: {
          status: decision,
          ...(decision === "APPROVED" ? { approvedAt: now } : {}),
        },
      });
      if (updatedProgress.count === 0) {
        throw new ReviewStateError(
          409,
          "Only the latest non-approved submission version can be reviewed.",
          "STALE_SUBMISSION",
        );
      }

      const updatedSubmission = await tx.projectSubmission.findUniqueOrThrow({
        where: { id: submission.id },
      });

      const requiredNodes = submission.userPath.nodes.filter((node) => node.isProgressionRequirement !== false);
      const completedBefore = requiredNodes.filter((node) => node.status === "COMPLETED").length;
      const totalNodes = requiredNodes.length;

      let progression: Awaited<ReturnType<typeof advanceProgressionAfterProjectApproval>> | null = null;
      let peerResult: Awaited<ReturnType<typeof recordProgressPeerEffects>> | null = null;
      let studentNotificationId: string | null = null;

      if (decision === "APPROVED") {
        progression = await advanceProgressionAfterProjectApproval(
          tx,
          submission.userPathId,
          submission.userPath.path.id,
          submission.nodeId,
        );

        if (progression.completedNode && progression.completedNode.isProgressionRequirement) {
          let peerContext: Awaited<ReturnType<typeof getPeerContextByUserPathId>> | null = null;
          try {
            peerContext = await getPeerContextByUserPathId(tx, submission.userPathId);
          } catch (error) {
            if (!(error instanceof PeerUnavailableError)) console.error("Could not resolve peer context:", error);
          }

          if (peerContext && peerContext.role.id === submission.userPath.path.roleId) {
            peerResult = await recordProgressPeerEffects(
              tx,
              peerContext,
              progression.completedNode.id,
              progression.completedNode.nodeTitle,
              completedBefore,
              totalNodes,
            );
          }
        }

        const notification = await createNotificationWithOutbox(tx, {
          userId: submission.userId,
          type: "PROJECT",
          title: `Project approved: ${submission.project.title}`,
          body: decisionNote || "Your project submission was approved and your learning-path progress has been updated.",
          targetUrl: `/path/projects/${submission.project.id}`,
          data: {
            projectId: submission.project.id,
            submissionId: submission.id,
            status: "APPROVED",
          },
        });
        studentNotificationId = notification.id;
      } else if (decision === "CHANGES_REQUESTED") {
        const notification = await createNotificationWithOutbox(tx, {
          userId: submission.userId,
          type: "PROJECT",
          title: `Changes requested: ${submission.project.title}`,
          body: decisionNote,
          targetUrl: `/path/projects/${submission.project.id}`,
          data: {
            projectId: submission.project.id,
            submissionId: submission.id,
            status: "CHANGES_REQUESTED",
          },
        });
        studentNotificationId = notification.id;
      }

      return {
        updatedSubmission,
        progression,
        peerResult,
        studentNotificationId,
        userId: submission.userId,
        pathId: submission.userPath.path.id,
        roleId: submission.userPath.path.roleId,
      };
    });

    if (outcome.studentNotificationId) {
      broadcastToUser(outcome.userId, "notification.created", {
        notificationId: outcome.studentNotificationId,
      });
    }

    const roleId = outcome.roleId;
    if (outcome.peerResult) {
      broadcastToRole(roleId, "feed.created", { activityId: outcome.peerResult.activity.id });
      broadcastToRole(roleId, "leaderboard.updated", { userId: outcome.userId });
      for (const peerNotification of outcome.peerResult.peerNotifications) {
        broadcastToUser(peerNotification.userId, "notification.created", {
          notificationId: peerNotification.notificationId,
        });
      }
    }
    if (outcome.progression?.isPathCompleted) {
      broadcastToRole(roleId, "alumni.updated", {
        userId: outcome.userId,
        pathId: outcome.pathId,
        completedAt: new Date().toISOString(),
      });
    }

    if (outcome.studentNotificationId || (outcome.peerResult?.peerNotifications.length ?? 0) > 0) {
      triggerOutboxProcessing();
    }

    return res.json({
      submission: outcome.updatedSubmission,
      progression: outcome.progression,
    });
  } catch (error) {
    if (error instanceof ReviewStateError) {
      return sendError(res, error.status, error.message, error.code, error.details);
    }
    console.error("Failed to review submission:", error);
    return sendError(res, 500, "Could not update submission review.", "SUBMISSION_REVIEW_FAILED");
  }
};
