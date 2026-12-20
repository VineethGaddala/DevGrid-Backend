import { Request, Response } from "express";
import { Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/prisma";
import { findLearningResource, normalizeTechnologyNames } from "../services/learningNodeService";
import { pathNodesInclude, toLearningNodes } from "../services/pathNodeLibraryService";
import { getPeerContext, PeerUnavailableError, recordProgressPeerEffects } from "../services/peerService";
import {
  nextDifficultyFromPassed,
  safeQuestionSet,
  selectStageQuestions,
} from "../services/assessmentSelectionService";
import { asQuestionBank, stageRules } from "../services/questionBankService";
import {
  countsAsIntegrityViolation,
  integrityActionForCount,
  integrityRetryAvailableAt,
  isAssessmentIntegrityEventName,
  protectedModeSupported,
} from "../services/assessmentIntegrityService";
import { broadcastToRole, broadcastToUser } from "../services/sseHub";
import { triggerOutboxProcessing } from "../services/outboxRunner";
import { advanceProgressionAfterNodeMastery } from "../services/projectProgressionService";
import type { AssessmentQuestion } from "../types/assessment";

const inputJson = (value: unknown) => value as Prisma.InputJsonValue;
const sendError = (res: Response, status: number, message: string, code: string, details: unknown = {}) =>
  res.status(status).json({ message, code, details });

const thresholds = Object.entries(stageRules).map(([difficulty, rule]) => ({ difficulty, ...rule }));

const stageResult = async (stageId: string) => {
  const stage = await prisma.assessmentStageAttempt.findUnique({
    where: { id: stageId },
    include: { assessmentAttempt: { include: { stageAttempts: true, nodeProgress: true } } },
  });
  if (!stage) return null;
  const passed = new Set(stage.assessmentAttempt.stageAttempts.filter((item) => item.status === "PASSED").map((item) => item.difficulty));
  return {
    stageAttemptId: stage.id,
    difficulty: stage.difficulty,
    score: stage.correctCount,
    totalQuestions: stage.totalQuestions,
    requiredCorrect: stage.requiredCorrect,
    passed: stage.status === "PASSED",
    failureReason: stage.integrityFailedAt ? "INTEGRITY_VIOLATION" : stage.status === "FAILED" ? "SCORE" : null,
    integrityViolationCount: stage.integrityViolationCount,
    retryAvailableAt: stage.retryAvailableAt,
    nextStage: stage.assessmentAttempt.status === "MASTERED" ? null : nextDifficultyFromPassed(passed),
    nodeCompleted: stage.assessmentAttempt.status === "MASTERED",
    nodeId: stage.assessmentAttempt.nodeProgress.nodeId,
  };
};

export const getAssessmentStatus = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");
  const nodeId = typeof req.params.nodeId === "string" ? req.params.nodeId : "";
  const resourceId = typeof req.params.resourceId === "string" ? req.params.resourceId : "";
  const userPath = await prisma.userPath.findFirst({
    where: { userId, isActive: true },
    include: { path: { include: pathNodesInclude }, nodes: true },
  });
  if (!userPath) return sendError(res, 404, "Active learning path not found.", "ACTIVE_PATH_NOT_FOUND");
  const node = toLearningNodes(userPath.path.pathNodes).find((entry) => entry.id === nodeId) ?? null;
  const resource = node ? findLearningResource(node, resourceId) : null;
  if (!node) return sendError(res, 404, "Learning node not found.", "NODE_NOT_FOUND");
  if (!resource || resource.type !== "VIDEO") return sendError(res, 404, "Video resource not found.", "RESOURCE_NOT_FOUND");
  const progress = userPath.nodes.find((entry) => entry.nodeId === nodeId);
  if (!progress || progress.status === "LOCKED") {
    return sendError(res, 403, "This learning node is not active.", "NODE_NOT_ACTIVE");
  }
  const assessment = await prisma.resourceAssessment.findUnique({
    where: { resourceId },
    include: {
      attempts: {
        where: { userPathId: userPath.id, nodeProgressId: progress.id },
        include: { stageAttempts: true },
      },
    },
  });
  if (assessment && assessment.nodeId !== node.id) {
    return sendError(res, 409, "Assessment source does not match this learning node.", "STALE_ASSESSMENT_SOURCE");
  }
  if (!assessment || assessment.status !== "PUBLISHED") {
    return res.json({ available: false, reason: "ASSESSMENT_NOT_PUBLISHED", thresholds });
  }
  const attempt = assessment.attempts[0] ?? null;
  const passed = new Set(attempt?.stageAttempts.filter((stage) => stage.status === "PASSED").map((stage) => stage.difficulty) ?? []);
  const activeStage = attempt?.stageAttempts.find((stage) => stage.status === "IN_PROGRESS") ?? null;
  const nextStage = attempt?.status === "MASTERED" ? null : nextDifficultyFromPassed(passed);
  return res.json({
    available: progress.status !== "COMPLETED",
    assessmentId: assessment.id,
    bankRevision: assessment.bankRevision,
    completedStages: [...passed],
    nextStage,
    resumeStage: activeStage?.difficulty ?? nextStage,
    activeStageAttemptId: activeStage?.id ?? null,
    mastered: attempt?.status === "MASTERED" || progress.status === "COMPLETED",
    thresholds,
  });
};

export const startAssessmentStage = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");
  if (!protectedModeSupported(req.body)) {
    return sendError(
      res,
      422,
      "This protected assessment requires a desktop browser with fullscreen and page-visibility support.",
      "PROTECTED_MODE_UNSUPPORTED",
    );
  }
  const assessmentId = typeof req.params.assessmentId === "string" ? req.params.assessmentId : "";
  const assessment = await prisma.resourceAssessment.findUnique({ where: { id: assessmentId } });
  if (!assessment) return sendError(res, 404, "Assessment not found.", "ASSESSMENT_NOT_FOUND");
  if (assessment.status !== "PUBLISHED") return sendError(res, 409, "Assessment is not published.", "ASSESSMENT_NOT_PUBLISHED");
  const userPath = await prisma.userPath.findFirst({
    where: { userId, isActive: true },
    include: { path: { include: pathNodesInclude }, nodes: true },
  });
  if (!userPath) return sendError(res, 403, "Assessment is outside the active learning path.", "WRONG_ACTIVE_PATH");
  const node = toLearningNodes(userPath.path.pathNodes).find((entry) => entry.id === assessment.nodeId) ?? null;
  const resource = node ? findLearningResource(node, assessment.resourceId) : null;
  if (!node || !resource) return sendError(res, 403, "Assessment is outside the active learning path.", "WRONG_ACTIVE_PATH");
  const assessmentTechnologies = normalizeTechnologyNames(assessment.nodeTechnologies);
  if (resource.type !== "VIDEO") return sendError(res, 409, "Assessment source is stale.", "STALE_ASSESSMENT_SOURCE");
  if (resource.url !== assessment.resourceUrlSnapshot
    || node.technologies.length !== assessmentTechnologies.length
    || node.technologies.some((technology, index) => technology !== assessmentTechnologies[index])) {
    return sendError(res, 409, "Assessment source is stale.", "STALE_ASSESSMENT_SOURCE");
  }
  const progress = userPath.nodes.find((entry) => entry.nodeId === assessment.nodeId);
  if (!progress || progress.status !== "ACTIVE") {
    return sendError(res, 403, progress?.status === "COMPLETED" ? "Learning node is already complete." : "Learning node is not active.", progress?.status === "COMPLETED" ? "NODE_COMPLETED" : "NODE_NOT_ACTIVE");
  }

  let attempt = await prisma.assessmentAttempt.findUnique({
    where: {
      userPathId_nodeProgressId_resourceAssessmentId: {
        userPathId: userPath.id,
        nodeProgressId: progress.id,
        resourceAssessmentId: assessment.id,
      },
    },
    include: { stageAttempts: { orderBy: { startedAt: "asc" } } },
  });
  if (attempt?.status === "MASTERED") return sendError(res, 409, "Learning node is already mastered.", "NODE_COMPLETED");
  if (attempt?.status === "INVALIDATED") {
    attempt = await prisma.$transaction(async (tx) => {
      await tx.assessmentStageAttempt.deleteMany({ where: { assessmentAttemptId: attempt!.id } });
      return tx.assessmentAttempt.update({
        where: { id: attempt!.id },
        data: {
          status: "IN_PROGRESS",
          bankRevision: assessment.bankRevision,
          startedAt: new Date(),
          completedAt: null,
        },
        include: { stageAttempts: true },
      });
    });
  }
  if (!attempt) {
    try {
      attempt = await prisma.assessmentAttempt.create({
        data: {
          userId,
          userPathId: userPath.id,
          nodeProgressId: progress.id,
          resourceAssessmentId: assessment.id,
          bankRevision: assessment.bankRevision,
        },
        include: { stageAttempts: true },
      });
    } catch (error: unknown) {
      if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
        attempt = await prisma.assessmentAttempt.findUniqueOrThrow({
          where: {
            userPathId_nodeProgressId_resourceAssessmentId: {
              userPathId: userPath.id,
              nodeProgressId: progress.id,
              resourceAssessmentId: assessment.id,
            },
          },
          include: { stageAttempts: { orderBy: { startedAt: "asc" } } },
        });
      } else {
        throw error;
      }
    }
  }
  const activeStage = attempt.stageAttempts.find((stage) => stage.status === "IN_PROGRESS");
  if (activeStage) {
    return res.json({
      stageAttemptId: activeStage.id,
      difficulty: activeStage.difficulty,
      attemptNumber: activeStage.attemptNumber,
      totalQuestions: activeStage.totalQuestions,
      requiredCorrect: activeStage.requiredCorrect,
      questions: safeQuestionSet(activeStage.questionSetJson as unknown as AssessmentQuestion[]),
      resumed: true,
      integrityMode: "PROCTOR_LITE",
      integrityViolationCount: activeStage.integrityViolationCount,
      warningRemaining: activeStage.integrityViolationCount === 0,
    });
  }

  if (attempt.bankRevision !== assessment.bankRevision) {
    attempt = await prisma.$transaction(async (tx) => {
      await tx.assessmentStageAttempt.deleteMany({ where: { assessmentAttemptId: attempt!.id } });
      return tx.assessmentAttempt.update({
        where: { id: attempt!.id },
        data: {
          bankRevision: assessment.bankRevision,
          startedAt: new Date(),
        },
        include: { stageAttempts: true },
      });
    });
  }

  const cooldownStage = attempt.stageAttempts
    .filter((stage) => stage.retryAvailableAt && stage.retryAvailableAt > new Date())
    .sort((left, right) => right.retryAvailableAt!.getTime() - left.retryAvailableAt!.getTime())[0];
  if (cooldownStage?.retryAvailableAt) {
    return sendError(res, 423, "This assessment stage is temporarily locked after an integrity failure.", "INTEGRITY_COOLDOWN_ACTIVE", {
      difficulty: cooldownStage.difficulty,
      retryAvailableAt: cooldownStage.retryAvailableAt,
    });
  }

  const passed = new Set(attempt.stageAttempts.filter((stage) => stage.status === "PASSED").map((stage) => stage.difficulty));
  const difficulty = nextDifficultyFromPassed(passed);
  if (!difficulty) return sendError(res, 409, "Assessment journey is already complete.", "NODE_COMPLETED");
  const attemptNumber = attempt.stageAttempts.filter((stage) => stage.difficulty === difficulty).length + 1;
  const previouslyAssignedIds = new Set(
    attempt.stageAttempts
      .filter((stage) => stage.difficulty === difficulty)
      .flatMap((stage) => (stage.questionSetJson as unknown as AssessmentQuestion[]).map((question) => question.id)),
  );
  try {
    const questionSet = selectStageQuestions(
      asQuestionBank(assessment.questionBankJson),
      difficulty,
      assessmentTechnologies,
      attemptNumber,
      previouslyAssignedIds,
    );
    const rule = stageRules[difficulty];
    const stage = await prisma.assessmentStageAttempt.create({
      data: {
        assessmentAttemptId: attempt.id,
        difficulty,
        attemptNumber,
        questionSetJson: inputJson(questionSet),
        totalQuestions: rule.totalQuestions,
        requiredCorrect: rule.requiredCorrect,
      },
    });
    return res.status(201).json({
      stageAttemptId: stage.id,
      difficulty,
      attemptNumber,
      totalQuestions: rule.totalQuestions,
      requiredCorrect: rule.requiredCorrect,
      questions: safeQuestionSet(questionSet),
      resumed: false,
      integrityMode: "PROCTOR_LITE",
      integrityViolationCount: 0,
      warningRemaining: true,
    });
  } catch (error: unknown) {
    if (error && typeof error === "object" && "name" in error && error.name === "AssessmentSelectionError") {
      return sendError(res, 422, error instanceof Error ? error.message : "Question selection failed.", "QUESTION_DISTRIBUTION_UNAVAILABLE", "details" in error ? error.details : {});
    }
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      const resumed = await prisma.assessmentStageAttempt.findFirst({
        where: { assessmentAttemptId: attempt.id, status: "IN_PROGRESS" },
      });
      if (resumed) return res.json({
        stageAttemptId: resumed.id,
        difficulty: resumed.difficulty,
        attemptNumber: resumed.attemptNumber,
        totalQuestions: resumed.totalQuestions,
        requiredCorrect: resumed.requiredCorrect,
        questions: safeQuestionSet(resumed.questionSetJson as unknown as AssessmentQuestion[]),
        resumed: true,
        integrityMode: "PROCTOR_LITE",
        integrityViolationCount: resumed.integrityViolationCount,
        warningRemaining: resumed.integrityViolationCount === 0,
      });
    }
    throw error;
  }
};

export const submitAssessmentStage = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");
  const stageId = typeof req.params.stageAttemptId === "string" ? req.params.stageAttemptId : "";
  const stage = await prisma.assessmentStageAttempt.findUnique({
    where: { id: stageId },
    include: {
      assessmentAttempt: {
        include: {
          nodeProgress: true,
          userPath: { include: { path: { select: { roleId: true } }, nodes: true } },
        },
      },
    },
  });
  if (!stage) return sendError(res, 404, "Stage attempt not found.", "STAGE_ATTEMPT_NOT_FOUND");
  if (stage.assessmentAttempt.userId !== userId) return sendError(res, 403, "This stage attempt belongs to another learner.", "FOREIGN_ATTEMPT");
  if (stage.integrityFailedAt) {
    return sendError(res, 409, "This stage was ended after repeated integrity violations.", "INTEGRITY_STAGE_FAILED", {
      retryAvailableAt: stage.retryAvailableAt,
      integrityViolationCount: stage.integrityViolationCount,
    });
  }
  if (stage.status !== "IN_PROGRESS") {
    const stored = await stageResult(stage.id);
    return res.json(stored);
  }
  if (stage.assessmentAttempt.status !== "IN_PROGRESS") {
    return sendError(res, 409, "Assessment attempt is no longer active.", "ATTEMPT_INVALIDATED");
  }
  const questions = stage.questionSetJson as unknown as AssessmentQuestion[];
  const responses = Array.isArray(req.body?.responses) ? req.body.responses : [];
  const responseByQuestion = new Map<string, string>();
  for (const response of responses) {
    if (!response || typeof response !== "object" || typeof response.questionId !== "string" || typeof response.selectedOptionId !== "string") {
      return sendError(res, 422, "Every response requires question and option IDs.", "INVALID_RESPONSES");
    }
    if (responseByQuestion.has(response.questionId)) return sendError(res, 422, "A question can be answered only once.", "DUPLICATE_RESPONSE");
    responseByQuestion.set(response.questionId, response.selectedOptionId);
  }
  if (responseByQuestion.size !== questions.length || questions.some((question) => !responseByQuestion.has(question.id))) {
    return sendError(res, 422, "All questions must be answered.", "INCOMPLETE_RESPONSES", { expected: questions.length, received: responseByQuestion.size });
  }
  for (const question of questions) {
    const selectedOptionId = responseByQuestion.get(question.id);
    if (!question.options.some((option) => option.id === selectedOptionId)) {
      return sendError(res, 422, "A selected option does not belong to its question.", "FOREIGN_OPTION", { questionId: question.id });
    }
  }
  const correctCount = questions.filter((question) => responseByQuestion.get(question.id) === question.correctOptionId).length;
  const passed = correctCount >= stage.requiredCorrect;
  const isAdvancedMastery = passed && stage.difficulty === "ADVANCED";

  let peerContext: Awaited<ReturnType<typeof getPeerContext>> | null = null;
  if (isAdvancedMastery) {
    try {
      peerContext = await getPeerContext(prisma, userId);
    } catch (error) {
      if (!(error instanceof PeerUnavailableError)) console.error("Could not resolve peer context:", error);
    }
  }
  const requiredNodes = stage.assessmentAttempt.userPath.nodes.filter((node) => node.isProgressionRequirement !== false);
  const completedBefore = requiredNodes.filter((node) => node.status === "COMPLETED").length;
  const totalNodes = requiredNodes.length;

  const outcome = await prisma.$transaction(async (tx) => {
    const updated = await tx.assessmentStageAttempt.updateMany({
      where: { id: stage.id, status: "IN_PROGRESS" },
      data: {
        correctCount,
        status: passed ? "PASSED" : "FAILED",
        submittedAt: new Date(),
      },
    });
    if (!updated.count) return { completedNow: false, peerResult: null };
    if (!isAdvancedMastery) return { completedNow: false, peerResult: null };

    await tx.assessmentAttempt.update({
      where: { id: stage.assessmentAttempt.id },
      data: { status: "MASTERED", completedAt: new Date() },
    });
    const completed = await tx.userNodeProgress.updateMany({
      where: { id: stage.assessmentAttempt.nodeProgressId, status: "ACTIVE" },
      data: {
        status: "COMPLETED",
        completedAt: new Date(),
      },
    });
    if (!completed.count) return { completedNow: false, peerResult: null, isPathCompleted: false };
    const progression = await advanceProgressionAfterNodeMastery(
      tx,
      stage.assessmentAttempt.userPathId,
      stage.assessmentAttempt.userPath.pathId,
      stage.assessmentAttempt.nodeProgress,
    );
    const peerResult = peerContext
      ? await recordProgressPeerEffects(
          tx,
          peerContext,
          stage.assessmentAttempt.nodeProgressId,
          stage.assessmentAttempt.nodeProgress.nodeTitle,
          completedBefore,
          totalNodes,
        )
      : null;
    return { completedNow: true, peerResult, isPathCompleted: progression.isPathCompleted };
  });

  if (outcome.peerResult) {
    const roleId = stage.assessmentAttempt.userPath.path.roleId;
    broadcastToRole(roleId, "feed.created", { activityId: outcome.peerResult.activity.id });
    broadcastToRole(roleId, "leaderboard.updated", { userId });
    if (outcome.isPathCompleted) {
      broadcastToRole(roleId, "alumni.updated", { userId, pathId: stage.assessmentAttempt.userPath.pathId, completedAt: new Date().toISOString() });
    }
    if (outcome.peerResult.milestone) {
      // broadcastToUser(userId, "notification.created", { notificationId: outcome.peerResult.learnerNotificationId, isPersonal: true });
      for (const notification of outcome.peerResult.peerNotifications) {
        broadcastToUser(notification.userId, "notification.created", { notificationId: notification.notificationId });
      }
      if (outcome.peerResult.peerNotifications.length > 0) {
        triggerOutboxProcessing();
      }
    }
  }
  const result = await stageResult(stage.id);
  return res.json(result);
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
class IntegrityStageFinished extends Error {}

const integrityEventResponse = (stage: {
  status: "IN_PROGRESS" | "PASSED" | "FAILED";
  integrityViolationCount: number;
  retryAvailableAt: Date | null;
}, counted: boolean) => ({
  integrityViolationCount: stage.integrityViolationCount,
  action: integrityActionForCount(stage.integrityViolationCount, counted),
  stageStatus: stage.status,
  retryAvailableAt: stage.retryAvailableAt,
});

export const recordAssessmentIntegrityEvent = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");
  const stageId = typeof req.params.stageAttemptId === "string" ? req.params.stageAttemptId : "";
  const eventId = req.body?.eventId;
  const type = req.body?.type;
  const occurredAt = typeof req.body?.occurredAt === "string" ? new Date(req.body.occurredAt) : null;

  if (typeof eventId !== "string" || !uuidPattern.test(eventId)) {
    return sendError(res, 422, "A valid integrity event ID is required.", "INVALID_INTEGRITY_EVENT_ID");
  }
  if (!isAssessmentIntegrityEventName(type)) {
    return sendError(res, 422, "Unknown assessment integrity event type.", "INVALID_INTEGRITY_EVENT_TYPE");
  }
  if (!occurredAt || !Number.isFinite(occurredAt.getTime()) || Math.abs(Date.now() - occurredAt.getTime()) > 24 * 60 * 60 * 1000) {
    return sendError(res, 422, "Integrity event time must be a valid recent timestamp.", "INVALID_INTEGRITY_EVENT_TIME");
  }

  const stage = await prisma.assessmentStageAttempt.findUnique({
    where: { id: stageId },
    include: { assessmentAttempt: { select: { userId: true } } },
  });
  if (!stage) return sendError(res, 404, "Stage attempt not found.", "STAGE_ATTEMPT_NOT_FOUND");
  if (stage.assessmentAttempt.userId !== userId) return sendError(res, 403, "This stage attempt belongs to another learner.", "FOREIGN_ATTEMPT");

  const counted = countsAsIntegrityViolation(type);
  const existing = await prisma.assessmentIntegrityEvent.findUnique({ where: { id: eventId } });
  if (existing) {
    if (existing.stageAttemptId !== stage.id) return sendError(res, 409, "Integrity event ID is already in use.", "INTEGRITY_EVENT_CONFLICT");
    return res.json(integrityEventResponse(stage, existing.countsAsViolation));
  }
  if (stage.status !== "IN_PROGRESS") {
    return sendError(res, 409, "This assessment stage is no longer active.", "STAGE_ALREADY_FINISHED");
  }

  try {
    const updated = await prisma.$transaction(async (tx) => {
      let incremented = await tx.assessmentStageAttempt.findUniqueOrThrow({ where: { id: stage.id } });
      if (counted) {
        const changed = await tx.assessmentStageAttempt.updateMany({
          where: { id: stage.id, status: "IN_PROGRESS", integrityViolationCount: { lt: 2 } },
          data: { integrityViolationCount: { increment: 1 } },
        });
        if (!changed.count) throw new IntegrityStageFinished();
        incremented = await tx.assessmentStageAttempt.findUniqueOrThrow({ where: { id: stage.id } });
      } else if (incremented.status !== "IN_PROGRESS") {
        throw new IntegrityStageFinished();
      }

      await tx.assessmentIntegrityEvent.create({
        data: {
          id: eventId,
          stageAttemptId: stage.id,
          type,
          countsAsViolation: counted,
          clientOccurredAt: occurredAt,
        },
      });
      if (!counted) return incremented;
      if (incremented.integrityViolationCount < 2) return incremented;
      const failedAt = new Date();
      return tx.assessmentStageAttempt.update({
        where: { id: stage.id },
        data: {
          status: "FAILED",
          integrityFailedAt: failedAt,
          retryAvailableAt: integrityRetryAvailableAt(failedAt),
          submittedAt: failedAt,
        },
      });
    });
    return res.status(201).json(integrityEventResponse(updated, counted));
  } catch (error: unknown) {
    if (error instanceof IntegrityStageFinished) {
      return sendError(res, 409, "This assessment stage is no longer active.", "STAGE_ALREADY_FINISHED");
    }
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      const duplicate = await prisma.assessmentIntegrityEvent.findUnique({ where: { id: eventId } });
      const current = await prisma.assessmentStageAttempt.findUnique({ where: { id: stage.id } });
      if (duplicate?.stageAttemptId === stage.id && current) return res.json(integrityEventResponse(current, duplicate.countsAsViolation));
    }
    throw error;
  }
};
