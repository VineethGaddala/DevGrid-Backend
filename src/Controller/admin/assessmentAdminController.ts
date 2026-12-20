import { createHash, randomUUID } from "crypto";
import { Request, Response } from "express";
import { Prisma } from "../../generated/prisma/client";
import { prisma } from "../../lib/prisma";
import { findLearningResource, normalizeTechnologyNames } from "../../services/learningNodeService";
import { pathNodesInclude, toLearningNodes } from "../../services/pathNodeLibraryService";
import {
  asQuestionBank,
  asTranscriptSections,
  validateQuestionBankForPublication,
  validateQuestionStructure,
} from "../../services/questionBankService";
import { parseTranscript, TranscriptValidationError } from "../../services/transcriptParser";
import { ASSESSMENT_PROMPT_VERSION, getAssessmentGenerationProgress } from "../../services/assessmentGenerationService";
import { getGroqAssessmentConfig } from "../../services/groqAssessmentService";
import { triggerOutboxProcessing } from "../../services/outboxRunner";

const inputJson = (value: unknown) => value as Prisma.InputJsonValue;
const sendError = (res: Response, status: number, message: string, code: string, details: unknown = {}) =>
  res.status(status).json({ message, code, details });

const assessmentIdParam = (req: Request) => typeof req.params.assessmentId === "string" ? req.params.assessmentId : "";

const loadAssessment = (assessmentId: string) => prisma.resourceAssessment.findUnique({ where: { id: assessmentId } });

const loadAssessmentSource = async (nodeId: string, resourceId: string) => {
  const resource = await prisma.learningResource.findUnique({ where: { id: resourceId }, include: { node: true } });
  if (!resource || resource.nodeId !== nodeId) return null;
  return {
    node: { id: resource.node.id, title: resource.node.title, technologies: resource.node.technologies },
    resource: { id: resource.id, title: resource.title, url: resource.url, type: resource.type },
  };
};

export const listPathAssessments = async (req: Request, res: Response) => {
  res.set("Cache-Control", "no-store");
  const pathId = typeof req.params.pathId === "string" ? req.params.pathId : "";
  const path = await prisma.path.findUnique({
    where: { id: pathId },
    select: { id: true, title: true, ...pathNodesInclude },
  });
  if (!path) return sendError(res, 404, "Learning path not found.", "PATH_NOT_FOUND");
  const nodes = toLearningNodes(path.pathNodes).filter((node) => node.nodeType === "LESSON");
  const resourceIds = nodes.flatMap((node) => node.resources.filter((resource) => resource.type === "VIDEO").map((resource) => resource.id));
  const assessments = resourceIds.length
    ? await prisma.resourceAssessment.findMany({ where: { resourceId: { in: resourceIds } } })
    : [];
  const assessmentIds = assessments.map((assessment) => assessment.id);
  const generationJobs = assessmentIds.length
    ? await prisma.$queryRaw<Array<{
        id: string;
        status: string;
        attempts: number;
        maxAttempts: number;
        lastError: string | null;
        availableAt: Date;
        lockedAt: Date | null;
        payload: Prisma.JsonValue;
      }>>`
        SELECT "id", "status", "attempts", "maxAttempts", "lastError", "availableAt", "lockedAt", "payload"
        FROM "OutboxJob"
        WHERE "type" = 'ASSESSMENT_GENERATION'
          AND ("payload"->>'assessmentId') IN (${Prisma.join(assessmentIds)})
        ORDER BY "createdAt" DESC
      `
    : [];
  const jobByAssessmentId = new Map<string, typeof generationJobs[number]>();
  for (const job of generationJobs) {
    const payload = job.payload && typeof job.payload === "object" && !Array.isArray(job.payload) ? job.payload : null;
    const candidateId = payload && "assessmentId" in payload ? payload.assessmentId : null;
    if (typeof candidateId === "string" && !jobByAssessmentId.has(candidateId)) jobByAssessmentId.set(candidateId, job);
  }
  const assessmentByResource = new Map(assessments.map((assessment) => [assessment.resourceId, assessment]));
  return res.json({
    path: { id: path.id, title: path.title },
    nodes: nodes.map((node) => ({
      id: node.id,
      title: node.title,
      technologies: node.technologies,
      videos: node.resources.filter((resource) => resource.type === "VIDEO").map((resource) => {
        const assessment = assessmentByResource.get(resource.id);
        return {
          resource,
          assessment: assessment ? {
            id: assessment.id,
            status: assessment.status,
            bankRevision: assessment.bankRevision,
            transcriptFormat: assessment.transcriptFormat,
            sourceName: assessment.sourceName,
            publishedAt: assessment.publishedAt,
            generationError: assessment.generationError,
            sectionCount: asTranscriptSections(assessment.transcriptSectionsJson).length,
            questionCount: asQuestionBank(assessment.questionBankJson).length,
            generationProgress: getAssessmentGenerationProgress(assessment.questionBankJson, normalizeTechnologyNames(assessment.nodeTechnologies)),
            generationJob: jobByAssessmentId.get(assessment.id) ?? null,
          } : null,
        };
      }),
    })),
  });
};

export const putTranscript = async (req: Request, res: Response) => {
  const pathId = typeof req.params.pathId === "string" ? req.params.pathId : "";
  const nodeId = typeof req.params.nodeId === "string" ? req.params.nodeId : "";
  const resourceId = typeof req.params.resourceId === "string" ? req.params.resourceId : "";
  const userId = req.user?.sub;
  if (!userId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");
  const { content, format, sourceName, authorizationBasis, authorizationConfirmed } = req.body;
  if (typeof sourceName !== "string" || !sourceName.trim()) {
    return sendError(res, 422, "A transcript source name is required.", "TRANSCRIPT_SOURCE_REQUIRED");
  }
  if (authorizationConfirmed !== true || typeof authorizationBasis !== "string" || !authorizationBasis.trim()) {
    return sendError(res, 422, "Transcript authorization must be confirmed and documented.", "TRANSCRIPT_AUTHORIZATION_REQUIRED");
  }
  const normalizedFormat = typeof format === "string" ? format.trim().toUpperCase() : "";
  if (!new Set(["VTT", "SRT"]).has(normalizedFormat)) {
    return sendError(res, 422, "Transcript format must be VTT or SRT.", "INVALID_TRANSCRIPT_FORMAT");
  }

  try {
    const path = await prisma.path.findUnique({ where: { id: pathId }, select: pathNodesInclude });
    if (!path) return sendError(res, 404, "Learning path not found.", "PATH_NOT_FOUND");
    const node = toLearningNodes(path.pathNodes).find((entry) => entry.id === nodeId && entry.nodeType === "LESSON") ?? null;
    if (!node) return sendError(res, 404, "Learning node not found.", "NODE_NOT_FOUND");
    const resource = findLearningResource(node, resourceId);
    if (!resource || resource.type !== "VIDEO") {
      return sendError(res, 404, "Video resource not found.", "RESOURCE_NOT_FOUND");
    }
    const sections = parseTranscript(content);
    const transcriptHash = createHash("sha256").update(content, "utf8").digest("hex");
    const existing = await prisma.resourceAssessment.findUnique({ where: { resourceId }, select: { id: true } });

    const assessment = await prisma.$transaction(async (tx) => {
      const saved = await tx.resourceAssessment.upsert({
        where: { resourceId },
        create: {
          nodeId,
          resourceId,
          resourceUrlSnapshot: resource.url,
          nodeTechnologies: node.technologies,
          transcriptFormat: normalizedFormat,
          transcriptHash,
          transcriptSectionsJson: inputJson(sections),
          questionBankJson: inputJson([]),
          status: "DRAFT",
          sourceName: typeof sourceName === "string" ? sourceName.trim() : null,
          authorizationBasis: authorizationBasis.trim(),
          authorizationConfirmedAt: new Date(),
          createdById: userId,
        },
        update: {
          nodeId,
          resourceUrlSnapshot: resource.url,
          nodeTechnologies: node.technologies,
          transcriptFormat: normalizedFormat,
          transcriptHash,
          transcriptSectionsJson: inputJson(sections),
          questionBankJson: inputJson([]),
          status: "DRAFT",
          generationError: null,
          sourceName: typeof sourceName === "string" ? sourceName.trim() : null,
          authorizationBasis: authorizationBasis.trim(),
          authorizationConfirmedAt: new Date(),
          publishedAt: null,
          publishedById: null,
        },
      });
      if (existing) {
        await tx.assessmentAttempt.updateMany({
          where: { resourceAssessmentId: saved.id, status: "IN_PROGRESS" },
          data: { status: "INVALIDATED" },
        });
      }
      return saved;
    });
    return res.json({
      assessment: { id: assessment.id, status: assessment.status, transcriptHash: assessment.transcriptHash },
      sections,
    });
  } catch (error) {
    if (error instanceof TranscriptValidationError) {
      return sendError(res, 422, error.message, "INVALID_TRANSCRIPT");
    }
    console.error("Could not save assessment transcript:", error);
    return sendError(res, 500, "Could not save the transcript.", "TRANSCRIPT_SAVE_FAILED");
  }
};

export const requestGeneration = async (req: Request, res: Response) => {
  const assessment = await loadAssessment(assessmentIdParam(req));
  if (!assessment) return sendError(res, 404, "Assessment not found.", "ASSESSMENT_NOT_FOUND");
  if (!getGroqAssessmentConfig().apiKey) return sendError(res, 503, "GROQ_API_KEY is not configured.", "GENERATION_PROVIDER_NOT_CONFIGURED");
  if (!assessment.transcriptHash || !assessment.authorizationConfirmedAt || !asTranscriptSections(assessment.transcriptSectionsJson).length) {
    return sendError(res, 422, "An authorized timestamped transcript is required.", "TRANSCRIPT_REQUIRED");
  }
  const source = await loadAssessmentSource(assessment.nodeId, assessment.resourceId);
  const currentNode = source?.node;
  const currentResource = source?.resource;
  const assessmentTechnologies = normalizeTechnologyNames(assessment.nodeTechnologies);
  if (!currentNode || currentResource?.type !== "VIDEO" || currentResource.url !== assessment.resourceUrlSnapshot
    || currentNode.technologies.length !== assessmentTechnologies.length
    || !currentNode.technologies.every((technology, index) => technology === assessmentTechnologies[index])) {
    return sendError(res, 409, "Assessment source or node technologies are stale.", "STALE_ASSESSMENT_SOURCE");
  }
  const queued = await prisma.$transaction(async (tx) => {
    const updated = await tx.resourceAssessment.updateMany({
      where: { id: assessment.id, status: { in: ["DRAFT", "REVIEW_REQUIRED", "FAILED"] } },
      data: { status: "GENERATION_QUEUED", generationError: null },
    });
    if (!updated.count) return false;
    await tx.outboxJob.create({ data: {
      type: "ASSESSMENT_GENERATION",
      payload: {
        assessmentId: assessment.id, transcriptHash: assessment.transcriptHash, bankRevision: assessment.bankRevision,
        promptVersion: ASSESSMENT_PROMPT_VERSION, requestedById: req.user?.sub ?? null,
        isRetry: assessment.status === "FAILED" || getAssessmentGenerationProgress(assessment.questionBankJson, assessmentTechnologies).accepted > 0,
      },
      dedupeKey: `assessment-generation:${assessment.id}:${randomUUID()}`,
      maxAttempts: 8,
    } });
    return true;
  });
  if (!queued) return sendError(res, 409, "Assessment generation is already active or the bank is not editable.", "GENERATION_NOT_AVAILABLE");
  triggerOutboxProcessing();
  return res.status(202).json({ assessmentId: assessment.id, status: "GENERATION_QUEUED", progress: getAssessmentGenerationProgress(assessment.questionBankJson, assessmentTechnologies) });
};

export const listQuestions = async (req: Request, res: Response) => {
  res.set("Cache-Control", "no-store");
  const assessment = await loadAssessment(assessmentIdParam(req));
  if (!assessment) return sendError(res, 404, "Assessment not found.", "ASSESSMENT_NOT_FOUND");
  const questions = asQuestionBank(assessment.questionBankJson).filter((question) => {
    const difficulty = typeof req.query.difficulty === "string" ? req.query.difficulty.toUpperCase() : null;
    const technology = typeof req.query.technology === "string" ? req.query.technology : null;
    const validation = typeof req.query.validation === "string" ? req.query.validation.toUpperCase() : null;
    const review = typeof req.query.review === "string" ? req.query.review.toUpperCase() : null;
    return (!difficulty || question.difficulty === difficulty)
      && (!technology || question.primaryTechnology === technology)
      && (!validation || question.aiValidation?.status === validation)
      && (!review || question.adminReview?.status === review);
  });
  const assessmentTechnologies = normalizeTechnologyNames(assessment.nodeTechnologies);
  return res.json({
    assessment: {
      id: assessment.id,
      status: assessment.status,
      bankRevision: assessment.bankRevision,
      technologies: assessmentTechnologies,
      generationProgress: getAssessmentGenerationProgress(assessment.questionBankJson, assessmentTechnologies),
    },
    transcriptSections: asTranscriptSections(assessment.transcriptSectionsJson),
    questions,
  });
};

const editableFields = [
  "primaryTechnology", "relatedTechnologies", "difficulty", "type", "prompt", "codeSnippet",
  "options", "correctOptionId", "explanation", "evidence",
] as const;

export const updateQuestion = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");
  const assessment = await loadAssessment(assessmentIdParam(req));
  if (!assessment) return sendError(res, 404, "Assessment not found.", "ASSESSMENT_NOT_FOUND");
  if (assessment.status === "PUBLISHED") {
    return sendError(res, 409, "Unpublish the bank before editing questions.", "PUBLISHED_BANK_IMMUTABLE");
  }
  if (["GENERATION_QUEUED", "GENERATING"].includes(assessment.status)) return sendError(res, 409, "Wait for generation to finish before editing.", "GENERATION_ACTIVE");
  const questionId = typeof req.params.questionId === "string" ? req.params.questionId : "";
  const bank = asQuestionBank(assessment.questionBankJson);
  const index = bank.findIndex((question) => question.id === questionId);
  if (index < 0) return sendError(res, 404, "Question not found.", "QUESTION_NOT_FOUND");
  const current = bank[index];
  if (!current) return sendError(res, 404, "Question not found.", "QUESTION_NOT_FOUND");
  const updates: Record<string, unknown> = {};
  for (const field of editableFields) {
    if (field in req.body) updates[field] = req.body[field];
  }
  const updated = {
    ...current,
    ...updates,
    id: current.id,
    adminReview: { status: "PENDING" as const, editedAt: new Date().toISOString(), reviewedById: userId },
  };
  const issues = validateQuestionStructure(
    updated,
    normalizeTechnologyNames(assessment.nodeTechnologies),
    asTranscriptSections(assessment.transcriptSectionsJson),
  );
  if (issues.length) return sendError(res, 422, "Question data is invalid.", "INVALID_QUESTION", { issues });
  bank[index] = updated;
  const saved = await prisma.resourceAssessment.updateMany({
    where: {
      id: assessment.id,
      status: { notIn: ["PUBLISHED", "GENERATION_QUEUED", "GENERATING"] },
      updatedAt: assessment.updatedAt,
    },
    data: { questionBankJson: inputJson(bank), status: "REVIEW_REQUIRED" },
  });
  if (!saved.count) {
    return sendError(res, 409, "Assessment changed concurrently; reload and retry.", "CONCURRENT_MODIFICATION");
  }
  return res.json({ question: updated });
};

export const approveQuestion = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");
  const assessment = await loadAssessment(assessmentIdParam(req));
  if (!assessment) return sendError(res, 404, "Assessment not found.", "ASSESSMENT_NOT_FOUND");
  if (assessment.status === "PUBLISHED") return sendError(res, 409, "Published banks are immutable.", "PUBLISHED_BANK_IMMUTABLE");
  if (["GENERATION_QUEUED", "GENERATING"].includes(assessment.status)) return sendError(res, 409, "Wait for generation to finish before reviewing.", "GENERATION_ACTIVE");
  const bank = asQuestionBank(assessment.questionBankJson);
  const index = bank.findIndex((question) => question.id === req.params.questionId);
  const question = bank[index];
  if (!question) return sendError(res, 404, "Question not found.", "QUESTION_NOT_FOUND");
  const candidate = {
    ...question,
    adminReview: {
      ...question.adminReview,
      status: "APPROVED" as const,
      editedAt: question.adminReview?.editedAt ?? new Date().toISOString(),
      reviewedById: userId,
    },
  };
  const issues = validateQuestionStructure(candidate, normalizeTechnologyNames(assessment.nodeTechnologies), asTranscriptSections(assessment.transcriptSectionsJson), true);
  if (issues.length) return sendError(res, 422, "Question is not ready for approval.", "QUESTION_NOT_APPROVABLE", { issues });
  bank[index] = candidate;
  const saved = await prisma.resourceAssessment.updateMany({
    where: {
      id: assessment.id,
      status: { notIn: ["PUBLISHED", "GENERATION_QUEUED", "GENERATING"] },
      updatedAt: assessment.updatedAt,
    },
    data: { questionBankJson: inputJson(bank), status: "REVIEW_REQUIRED" },
  });
  if (!saved.count) {
    return sendError(res, 409, "Assessment changed concurrently; reload and retry.", "CONCURRENT_MODIFICATION");
  }
  return res.json({ question: candidate });
};

export const approveAllQuestions = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");
  const assessment = await loadAssessment(assessmentIdParam(req));
  if (!assessment) return sendError(res, 404, "Assessment not found.", "ASSESSMENT_NOT_FOUND");
  if (assessment.status === "PUBLISHED") return sendError(res, 409, "Published banks are immutable.", "PUBLISHED_BANK_IMMUTABLE");
  if (["GENERATION_QUEUED", "GENERATING"].includes(assessment.status)) {
    return sendError(res, 409, "Wait for generation to finish before reviewing.", "GENERATION_ACTIVE");
  }
  const bank = asQuestionBank(assessment.questionBankJson);
  if (!bank.length) return sendError(res, 422, "There are no questions to approve.", "QUESTION_BANK_EMPTY");
  const reviewedAt = new Date().toISOString();
  const technologies = normalizeTechnologyNames(assessment.nodeTechnologies);
  const sections = asTranscriptSections(assessment.transcriptSectionsJson);
  let approvedCount = 0;
  const candidates = bank.map((question) => {
    if (question.adminReview?.status === "REJECTED" || question.aiValidation?.status !== "PASSED") {
      return question;
    }
    approvedCount += 1;
    return {
      ...question,
      adminReview: {
        ...question.adminReview,
        status: "APPROVED" as const,
        editedAt: question.adminReview?.editedAt ?? reviewedAt,
        reviewedById: userId,
      },
    };
  });
  if (!approvedCount) {
    return sendError(res, 422, "No eligible AI-validated questions are available to approve.", "QUESTION_BANK_NOT_APPROVABLE");
  }
  const issues = candidates
    .filter((question) => question.adminReview?.status === "APPROVED")
    .flatMap((question) => validateQuestionStructure(question, technologies, sections, true));
  if (issues.length) {
    return sendError(res, 422, "Some questions are not ready for approval.", "QUESTION_BANK_NOT_APPROVABLE", { issues });
  }
  const saved = await prisma.resourceAssessment.updateMany({
    where: {
      id: assessment.id,
      status: { notIn: ["PUBLISHED", "GENERATION_QUEUED", "GENERATING"] },
      updatedAt: assessment.updatedAt,
    },
    data: { questionBankJson: inputJson(candidates), status: "REVIEW_REQUIRED" },
  });
  if (!saved.count) {
    return sendError(res, 409, "Assessment changed concurrently; reload and retry.", "CONCURRENT_MODIFICATION");
  }
  return res.json({ approvedCount, reviewedAt });
};

export const rejectQuestion = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");
  const assessment = await loadAssessment(assessmentIdParam(req));
  if (!assessment) return sendError(res, 404, "Assessment not found.", "ASSESSMENT_NOT_FOUND");
  if (assessment.status === "PUBLISHED") return sendError(res, 409, "Published banks are immutable.", "PUBLISHED_BANK_IMMUTABLE");
  if (["GENERATION_QUEUED", "GENERATING"].includes(assessment.status)) return sendError(res, 409, "Wait for generation to finish before reviewing.", "GENERATION_ACTIVE");
  const bank = asQuestionBank(assessment.questionBankJson);
  const index = bank.findIndex((question) => question.id === req.params.questionId);
  const question = bank[index];
  if (!question) return sendError(res, 404, "Question not found.", "QUESTION_NOT_FOUND");
  const rejected = {
    ...question,
    adminReview: { ...question.adminReview, status: "REJECTED" as const, reviewedById: userId },
  };
  bank[index] = rejected;
  const saved = await prisma.resourceAssessment.updateMany({
    where: {
      id: assessment.id,
      status: { notIn: ["PUBLISHED", "GENERATION_QUEUED", "GENERATING"] },
      updatedAt: assessment.updatedAt,
    },
    data: { questionBankJson: inputJson(bank), status: "REVIEW_REQUIRED" },
  });
  if (!saved.count) {
    return sendError(res, 409, "Assessment changed concurrently; reload and retry.", "CONCURRENT_MODIFICATION");
  }
  return res.json({ question: rejected });
};

export const publishAssessment = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return sendError(res, 401, "Authentication required.", "UNAUTHENTICATED");
  const assessment = await loadAssessment(assessmentIdParam(req));
  if (!assessment) return sendError(res, 404, "Assessment not found.", "ASSESSMENT_NOT_FOUND");
  if (["GENERATION_QUEUED", "GENERATING"].includes(assessment.status)) return sendError(res, 409, "Wait for generation to finish before publishing.", "GENERATION_ACTIVE");
  const source = await loadAssessmentSource(assessment.nodeId, assessment.resourceId);
  const currentNode = source?.node;
  const currentResource = source?.resource;
  const assessmentTechnologies = normalizeTechnologyNames(assessment.nodeTechnologies);
  const sourceIsCurrent = currentNode && currentResource?.type === "VIDEO"
    && currentResource.url === assessment.resourceUrlSnapshot
    && currentNode.technologies.length === assessmentTechnologies.length
    && currentNode.technologies.every((technology, index) => technology === assessmentTechnologies[index]);
  if (!sourceIsCurrent) {
    return sendError(res, 409, "Assessment source or node technologies are stale.", "STALE_ASSESSMENT_SOURCE");
  }
  if (!assessment.transcriptHash || !assessment.authorizationConfirmedAt) {
    return sendError(res, 422, "An authorized transcript is required before publication.", "TRANSCRIPT_REQUIRED");
  }
  const result = validateQuestionBankForPublication(
    assessment.questionBankJson,
    assessmentTechnologies,
    asTranscriptSections(assessment.transcriptSectionsJson),
  );
  if (!result.valid) {
    return sendError(res, 422, "Question bank does not meet publication requirements.", "INVALID_QUESTION_BANK", result);
  }
  const published = await prisma.resourceAssessment.update({
    where: { id: assessment.id },
    data: {
      status: "PUBLISHED",
      bankRevision: { increment: 1 },
      publishedAt: new Date(),
      publishedById: userId,
      generationError: null,
    },
  });
  return res.json({ id: published.id, status: published.status, bankRevision: published.bankRevision, counts: result.counts });
};

export const unpublishAssessment = async (req: Request, res: Response) => {
  const assessment = await prisma.resourceAssessment.findUnique({ where: { id: assessmentIdParam(req) } });
  if (!assessment) return sendError(res, 404, "Assessment not found.", "ASSESSMENT_NOT_FOUND");
  if (assessment.status !== "PUBLISHED") return sendError(res, 409, "Assessment is not published.", "ASSESSMENT_NOT_PUBLISHED");
  const updated = await prisma.resourceAssessment.update({
    where: { id: assessment.id },
    data: { status: "REVIEW_REQUIRED", publishedAt: null, publishedById: null },
  });
  return res.json({ id: updated.id, status: updated.status });
};
