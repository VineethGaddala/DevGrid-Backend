import { randomUUID } from "crypto";
import { Prisma } from "../../generated/prisma/client";
import { prisma, type DatabaseClient } from "../../lib/prisma";
import type { RubricCriterion } from "../../types/project";
import {
  AiReviewRequestError,
  runProjectAiReviewGraph,
  type ReviewGraphDependencies,
} from "./reviewGraph";
import type { AiCodeReviewReport } from "./reviewSchemas";
import { AuthenticityReportSchema } from "../repoAuthenticity/authenticitySchemas";

const inputJson = (value: unknown) => value as Prisma.InputJsonValue;
const PROCESSING_STALE_MS = 15 * 60 * 1000;

export class NonRetryableAiReviewError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NonRetryableAiReviewError";
  }
}

const asStringArray = (value: Prisma.JsonValue): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const asRubricArray = (value: Prisma.JsonValue): RubricCriterion[] =>
  Array.isArray(value) ? (value as unknown as RubricCriterion[]) : [];

export const enqueueProjectAiReview = async (
  db: DatabaseClient,
  input: { submissionId: string; projectId: string; commitSha: string },
) =>
  db.outboxJob.create({
    data: {
      type: "PROJECT_AI_REVIEW",
      payload: {
        submissionId: input.submissionId,
        projectId: input.projectId,
        commitSha: input.commitSha,
      },
      dedupeKey: `project-ai-review:${input.submissionId}:${randomUUID()}`,
      maxAttempts: 4,
    },
    select: { id: true },
  });

export interface AiReviewProcessorDeps extends ReviewGraphDependencies {
  db?: typeof prisma;
  runGraph?: (
    input: Parameters<typeof runProjectAiReviewGraph>[0],
    deps?: ReviewGraphDependencies,
  ) => Promise<AiCodeReviewReport>;
}

export const processProjectAiReview = async (
  payload: Record<string, unknown>,
  deps: AiReviewProcessorDeps = {},
) => {
  const db = deps.db ?? prisma;
  const runGraph = deps.runGraph ?? runProjectAiReviewGraph;

  const submissionId = typeof payload.submissionId === "string" ? payload.submissionId : "";
  if (!submissionId) return;

  const submission = await db.projectSubmission.findUnique({
    where: { id: submissionId },
    include: {
      project: true,
      progress: {
        select: { id: true, latestSubmissionId: true, status: true },
      },
    },
  });
  if (!submission) return;

  // Skip superseded versions or submissions already finalized by an admin.
  if (submission.progress.latestSubmissionId !== submission.id || submission.status === "APPROVED") {
    return;
  }

  if (!submission.project.isAiReviewPilot) {
    await db.projectSubmission.updateMany({
      where: { id: submission.id, aiReviewStatus: { in: ["QUEUED", "PROCESSING", "FAILED"] } },
      data: { aiReviewStatus: "NOT_REQUIRED", aiReviewError: null },
    });
    return;
  }

  if (submission.repoVerificationStatus !== "VERIFIED" || !submission.commitSha) {
    await db.projectSubmission.updateMany({
      where: { id: submission.id, aiReviewStatus: { in: ["QUEUED", "PROCESSING", "FAILED"] } },
      data: {
        aiReviewStatus: "SKIPPED_UNVERIFIED",
        aiReviewError: "AI code review requires a verified GitHub repository snapshot with a valid commit SHA.",
      },
    });
    return;
  }

  const staleThreshold = new Date(Date.now() - PROCESSING_STALE_MS);
  const claimed = await db.projectSubmission.updateMany({
    where: {
      id: submission.id,
      OR: [
        { aiReviewStatus: { in: ["QUEUED", "FAILED"] } },
        { aiReviewStatus: "PROCESSING", updatedAt: { lt: staleThreshold } },
      ],
    },
    data: {
      aiReviewStatus: "PROCESSING",
      aiReviewError: null,
    },
  });
  if (!claimed.count) {
    return;
  }

  let previousDecisionNote: string | null = null;
  if (submission.version > 1) {
    const previous = await db.projectSubmission.findFirst({
      where: {
        progressId: submission.progressId,
        version: { lt: submission.version },
        decisionNote: { not: null },
      },
      orderBy: { version: "desc" },
      select: { decisionNote: true },
    });
    previousDecisionNote = previous?.decisionNote ?? null;
  }

  const parsedAuthenticity = AuthenticityReportSchema.safeParse(submission.authenticityReportJson);
  const authenticitySummary = parsedAuthenticity.success
    ? {
        riskLevel: parsedAuthenticity.data.riskLevel,
        riskScore: parsedAuthenticity.data.riskScore,
        flags: parsedAuthenticity.data.flags.map((f) => ({
          code: f.code,
          severity: f.severity,
          title: f.title,
          detail: f.detail,
        })),
      }
    : null;

  try {
    const report = await runGraph(
      {
        submissionId: submission.id,
        version: submission.version,
        repoOwner: submission.repoOwner,
        repoName: submission.repoName,
        branchName: submission.branchName || "main",
        commitSha: submission.commitSha,
        liveUrl: submission.liveUrl,
        studentNotes: submission.notes,
        previousDecisionNote,
        authenticitySummary,
        projectSpec: {
          id: submission.project.id,
          title: submission.project.title,
          stage: submission.project.stage,
          description: submission.project.description,
          problemStatement: submission.project.problemStatement,
          learningObjectives: asStringArray(submission.project.learningObjectivesJson),
          functionalRequirements: asStringArray(submission.project.functionalRequirementsJson),
          technicalRequirements: asStringArray(submission.project.technicalRequirementsJson),
          constraints: asStringArray(submission.project.constraintsJson),
          expectedDeliverables: asStringArray(submission.project.expectedDeliverablesJson),
          evaluationRubric: asRubricArray(submission.project.evaluationRubricJson),
          requiresAutomatedTests: submission.project.requiresAutomatedTests,
          requiresGitHubActionsEvidence: submission.project.requiresGitHubActionsEvidence,
        },
      },
      deps,
    );

    // Confirm this submission is still the latest before persisting completed results.
    const latest = await db.projectSubmission.findUnique({
      where: { id: submission.id },
      select: { progress: { select: { latestSubmissionId: true } } },
    });
    if (!latest || latest.progress.latestSubmissionId !== submission.id) return;

    await db.projectSubmission.update({
      where: { id: submission.id },
      data: {
        aiReviewStatus: "COMPLETED",
        aiReviewVerdict: report.verdict,
        aiReviewJson: inputJson(report),
        aiReviewError: null,
        aiReviewedAt: new Date(),
      },
    });
  } catch (error: unknown) {
    if (error instanceof AiReviewRequestError && error.retryable) {
      await db.projectSubmission.updateMany({
        where: { id: submission.id, aiReviewStatus: "PROCESSING" },
        data: {
          aiReviewStatus: "QUEUED",
          aiReviewError: error.message.slice(0, 1000),
        },
      });
      throw error;
    }

    const message = error instanceof Error ? error.message : "Unknown AI code review failure";
    await db.projectSubmission.updateMany({
      where: { id: submission.id, aiReviewStatus: "PROCESSING" },
      data: {
        aiReviewStatus: "FAILED",
        aiReviewError: message.slice(0, 2000),
      },
    });
    throw new NonRetryableAiReviewError(message);
  }
};
