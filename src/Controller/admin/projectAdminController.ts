import { Request, Response } from "express";
import { Prisma, ProjectStage, ProjectStatus, ProjectSubmissionStatus } from "../../generated/prisma/client";
import { prisma } from "../../lib/prisma";
import { createNotificationWithOutbox } from "../../services/notificationService";
import { getPeerContextByUserPathId, PeerUnavailableError, recordProgressPeerEffects } from "../../services/peerService";
import { advanceProgressionAfterProjectApproval } from "../../services/projectProgressionService";
import {
  isValidUuid,
  normalizePathProjectsInput,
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
  isAiReviewPilot: boolean;
  requiresGitHubActionsEvidence: boolean;
  createdAt: Date;
  updatedAt: Date;
  _count?: { pathLinks: number; submissions: number };
  pathLinks?: Array<{
    id: string;
    pathId: string;
    nodeId: string | null;
    order: number;
    isProgressionRequirement: boolean;
    path: { id: string; title: string };
    node: { id: string; title: string } | null;
  }>;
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
  createdAt: project.createdAt,
  updatedAt: project.updatedAt,
  ...(project._count ? { counts: project._count } : {}),
  ...(project.pathLinks
    ? {
        pathLinks: project.pathLinks.map((link) => ({
          ...link,
          stage: project.stage,
        })),
      }
    : {}),
});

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
    const { page, limit } = pagination(req);

    const stage = rawStage ? normalizeSupportedStage(rawStage) : undefined;
    if (rawStatus && !PROJECT_STATUSES.has(rawStatus as ProjectStatus)) {
      return sendError(res, 422, "Invalid project status filter.", "INVALID_PROJECT_STATUS");
    }

    const where = {
      ...(stage ? { stage } : {}),
      ...(rawStatus ? { status: rawStatus as ProjectStatus } : {}),
    };

    const [total, projects] = await Promise.all([
      prisma.project.count({ where }),
      prisma.project.findMany({
        where,
        orderBy: [{ stage: "asc" }, { createdAt: "asc" }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          _count: { select: { pathLinks: true, submissions: true } },
          pathLinks: {
            orderBy: { order: "asc" },
            include: {
              path: { select: { id: true, title: true } },
              node: { select: { id: true, title: true } },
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
        _count: { select: { pathLinks: true, submissions: true } },
        pathLinks: {
          orderBy: { order: "asc" },
          include: {
            path: { select: { id: true, title: true } },
            node: { select: { id: true, title: true } },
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
        isAiReviewPilot: input.isAiReviewPilot,
        requiresGitHubActionsEvidence: input.requiresGitHubActionsEvidence,
        createdById: userId,
      },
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
    if (existing.stage !== input.stage) {
      const linkCount = await prisma.pathProject.count({ where: { projectId: id } });
      if (linkCount > 0) {
        return sendError(
          res,
          409,
          "Cannot change stage while this project is attached to one or more learning paths.",
          "PROJECT_STAGE_IN_USE",
          { linkCount },
        );
      }
    }
    const updated = await prisma.project.update({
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
        isAiReviewPilot: input.isAiReviewPilot,
        requiresGitHubActionsEvidence: input.requiresGitHubActionsEvidence,
      },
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
      prisma.pathProject.count({ where: { projectId: id } }),
      prisma.projectSubmission.count({ where: { projectId: id } }),
    ]);
    if (linkCount > 0 || submissionCount > 0) {
      return sendError(
        res,
        409,
        "Projects linked to learning paths or submissions cannot be deleted. Archive the project instead.",
        "PROJECT_IN_USE",
        { linkCount, submissionCount },
      );
    }
    await prisma.project.delete({ where: { id } });
    return res.status(204).send();
  } catch (error: unknown) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2025") {
      return sendError(res, 404, "Project not found.", "PROJECT_NOT_FOUND");
    }
    console.error("Failed to delete project:", error);
    return sendError(res, 500, "Could not delete project.", "PROJECT_DELETE_FAILED");
  }
};

export const getPathProjects = async (req: Request, res: Response) => {
  const pathId = typeof req.params.pathId === "string" ? req.params.pathId.trim() : "";
  if (!isValidUuid(pathId)) return sendError(res, 400, "Valid Path ID is required.", "INVALID_PATH_ID");

  try {
    const path = await prisma.path.findUnique({
      where: { id: pathId },
      select: {
        id: true,
        title: true,
        roleId: true,
        pathNodes: {
          orderBy: { order: "asc" },
          include: { node: { select: { id: true, title: true } } },
        },
        pathProjects: {
          orderBy: { order: "asc" },
          include: {
            project: { select: { id: true, slug: true, title: true, stage: true, status: true, mode: true, isAiReviewPilot: true } },
            node: { select: { id: true, title: true } },
            _count: { select: { submissions: true } },
          },
        },
      },
    });
    if (!path) return sendError(res, 404, "Learning path not found.", "PATH_NOT_FOUND");

    const availableProjects = await prisma.project.findMany({
      where: { status: { not: "ARCHIVED" } },
      orderBy: [{ stage: "asc" }, { title: "asc" }],
      select: { id: true, slug: true, title: true, stage: true, status: true, mode: true, isAiReviewPilot: true },
    });

    return res.json({
      path: {
        id: path.id,
        title: path.title,
        roleId: path.roleId,
        nodes: path.pathNodes.map((link) => ({
          id: link.node.id,
          title: link.node.title,
          order: link.order,
        })),
      },
      pathProjects: path.pathProjects.map((item) => ({
        id: item.id,
        projectId: item.projectId,
        nodeId: item.nodeId,
        order: item.order,
        stage: item.project.stage,
        isProgressionRequirement: item.isProgressionRequirement,
        requireNodeAssessmentBeforeSubmit: item.requireNodeAssessmentBeforeSubmit,
        submissionCount: item._count.submissions,
        project: item.project,
        node: item.node,
      })),
      availableProjects,
    });
  } catch (error) {
    console.error("Failed to fetch path projects:", error);
    return sendError(res, 500, "Could not load path projects.", "PATH_PROJECTS_FETCH_FAILED");
  }
};

export const syncPathProjects = async (req: Request, res: Response) => {
  const pathId = typeof req.params.pathId === "string" ? req.params.pathId.trim() : "";
  if (!isValidUuid(pathId)) return sendError(res, 400, "Valid Path ID is required.", "INVALID_PATH_ID");

  try {
    const path = await prisma.path.findUnique({
      where: { id: pathId },
      include: {
        pathNodes: { select: { nodeId: true } },
        pathProjects: {
          include: { _count: { select: { submissions: true } } },
        },
      },
    });
    if (!path) return sendError(res, 404, "Learning path not found.", "PATH_NOT_FOUND");

    const desired = normalizePathProjectsInput(req.body?.projects);
    const validNodeIds = new Set(path.pathNodes.map((link) => link.nodeId));
    for (const item of desired) {
      if (item.nodeId && !validNodeIds.has(item.nodeId)) {
        return sendError(
          res,
          422,
          "Selected learning node does not belong to this learning path.",
          "INVALID_PATH_NODE",
          { nodeId: item.nodeId },
        );
      }
    }

    if (desired.length) {
      const projects = await prisma.project.findMany({
        where: { id: { in: desired.map((item) => item.projectId) } },
        select: { id: true, status: true, stage: true },
      });
      if (projects.length !== desired.length) {
        return sendError(res, 404, "One or more selected projects do not exist.", "PROJECT_NOT_FOUND");
      }
      if (projects.some((project) => project.status === "ARCHIVED")) {
        return sendError(res, 422, "Archived projects cannot be assigned to a learning path.", "ARCHIVED_PROJECT_ASSIGNMENT");
      }
      const projectById = new Map(projects.map((project) => [project.id, project]));
      let seenFs1 = false;
      for (const item of desired) {
        const projectStage = projectById.get(item.projectId)?.stage;
        if (projectStage === "FS_1") {
          seenFs1 = true;
        } else if (seenFs1) {
          return sendError(
            res,
            422,
            "FS_0 projects must be ordered before FS_1 projects.",
            "INVALID_STAGE_ORDER",
          );
        }
      }
    }

    const desiredProjectIds = new Set(desired.map((item) => item.projectId));
    const removedWithSubmissions = path.pathProjects.filter(
      (existing) => !desiredProjectIds.has(existing.projectId) && existing._count.submissions > 0,
    );
    if (removedWithSubmissions.length) {
      return sendError(
        res,
        409,
        "Projects that already have student submissions cannot be removed from this path.",
        "PATH_PROJECT_HAS_SUBMISSIONS",
        { projectIds: removedWithSubmissions.map((item) => item.projectId) },
      );
    }

    const existingByProjectId = new Map(path.pathProjects.map((item) => [item.projectId, item]));
    await prisma.$transaction(async (tx) => {
      const currentPathNodes = await tx.pathNode.findMany({
        where: { pathId },
        select: { nodeId: true },
      });
      const currentValidNodeIds = new Set(currentPathNodes.map((link) => link.nodeId));
      for (const item of desired) {
        if (item.nodeId && !currentValidNodeIds.has(item.nodeId)) {
          throw new ProjectValidationError(
            "Selected learning node does not belong to this learning path.",
            "INVALID_PATH_NODE",
            { nodeId: item.nodeId },
          );
        }
      }
      const toRemove = path.pathProjects.filter((existing) => !desiredProjectIds.has(existing.projectId));
      if (toRemove.length) {
        await tx.pathProject.deleteMany({
          where: { id: { in: toRemove.map((item) => item.id) } },
        });
      }

      // Shift retained rows to negative temporary orders so reordering never hits @@unique([pathId, order]).
      let tempOrder = -1;
      for (const item of desired) {
        const existing = existingByProjectId.get(item.projectId);
        if (existing) {
          await tx.pathProject.update({
            where: { id: existing.id },
            data: { order: tempOrder },
          });
          tempOrder -= 1;
        }
      }

      for (const item of desired) {
        const existing = existingByProjectId.get(item.projectId);
        if (existing) {
          await tx.pathProject.update({
            where: { id: existing.id },
            data: {
              nodeId: item.nodeId,
              order: item.order,
              isProgressionRequirement: item.isProgressionRequirement,
              requireNodeAssessmentBeforeSubmit: item.requireNodeAssessmentBeforeSubmit,
            },
          });
        } else {
          await tx.pathProject.create({
            data: {
              pathId,
              projectId: item.projectId,
              nodeId: item.nodeId,
              order: item.order,
              isProgressionRequirement: item.isProgressionRequirement,
              requireNodeAssessmentBeforeSubmit: item.requireNodeAssessmentBeforeSubmit,
            },
          });
        }
      }
    });

    return getPathProjects(req, res);
  } catch (error: unknown) {
    if (error instanceof ProjectValidationError) {
      return sendError(res, 422, error.message, error.code, error.details);
    }
    console.error("Failed to sync path projects:", error);
    return sendError(res, 500, "Could not update path project associations.", "PATH_PROJECTS_SYNC_FAILED");
  }
};

export const listProjectSubmissions = async (req: Request, res: Response) => {
  try {
    const status = typeof req.query.status === "string" ? req.query.status.trim().toUpperCase() : "";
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

    const where = {
      ...(status ? { status: status as ProjectSubmissionStatus } : {}),
      ...(projectId ? { projectId } : {}),
      ...(pathId ? { pathProject: { pathId } } : {}),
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
          project: { select: { id: true, title: true, stage: true, isAiReviewPilot: true } },
          pathProject: {
            select: {
              id: true,
              order: true,
              isProgressionRequirement: true,
              path: { select: { id: true, title: true } },
              node: { select: { id: true, title: true } },
            },
          },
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
        pathProject: item.pathProject,
      })),
      pagination: paginateMeta(total, page, limit),
    });
  } catch (error) {
    console.error("Failed to list project submissions:", error);
    return sendError(res, 500, "Could not load project submissions.", "SUBMISSIONS_FETCH_FAILED");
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
          pathProject: { select: { id: true, nodeId: true, isProgressionRequirement: true } },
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

      const completedBefore = submission.userPath.nodes.filter((node) => node.status === "COMPLETED").length;
      const totalNodes = submission.userPath.nodes.length;

      let progression: Awaited<ReturnType<typeof advanceProgressionAfterProjectApproval>> | null = null;
      let peerResult: Awaited<ReturnType<typeof recordProgressPeerEffects>> | null = null;
      let studentNotificationId: string | null = null;

      if (decision === "APPROVED") {
        progression = await advanceProgressionAfterProjectApproval(
          tx,
          submission.userPathId,
          submission.userPath.path.id,
          submission.pathProject,
        );

        if (progression.completedNode) {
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
          targetUrl: `/projects/${submission.project.id}`,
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
          targetUrl: `/projects/${submission.project.id}`,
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
