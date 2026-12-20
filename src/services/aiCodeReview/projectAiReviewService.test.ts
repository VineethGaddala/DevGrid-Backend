import { describe, expect, it, vi } from "vitest";
import { AiReviewRequestError } from "./reviewGraph";
import { NonRetryableAiReviewError, processProjectAiReview } from "./projectAiReviewService";
import type { AiCodeReviewReport } from "./reviewSchemas";

const SHA = "e".repeat(40);

const makeSubmission = (overrides: Record<string, unknown> = {}) => ({
  id: "sub-1",
  version: 1,
  progressId: "prog-1",
  repoOwner: "octocat",
  repoName: "portfolio",
  branchName: "main",
  commitSha: SHA,
  repoVerificationStatus: "VERIFIED",
  liveUrl: null,
  notes: "First submission",
  status: "SUBMITTED",
  aiReviewStatus: "QUEUED",
  project: {
    id: "proj-1",
    title: "React Portfolio",
    stage: "FS_0",
    description: "Portfolio",
    problemStatement: "Showcase work",
    learningObjectivesJson: [],
    functionalRequirementsJson: [],
    technicalRequirementsJson: [],
    constraintsJson: [],
    expectedDeliverablesJson: [],
    evaluationRubricJson: [],
    isAiReviewPilot: true,
    requiresAutomatedTests: false,
    requiresGitHubActionsEvidence: false,
  },
  progress: {
    id: "prog-1",
    latestSubmissionId: "sub-1",
    status: "SUBMITTED",
  },
  ...overrides,
});

const sampleReport: AiCodeReviewReport = {
  verdict: "LOOKS_CLEAR",
  summary: "Well structured portfolio.",
  rubricEvaluations: [],
  strengths: ["Modular React components"],
  improvementSuggestions: [],
  securityAndQualityFlags: [],
  previousFeedbackStatus: "NOT_APPLICABLE",
  previousFeedbackSummary: null,
  metadata: {
    commitSha: SHA,
    branchName: "main",
    model: "openai/gpt-oss-120b",
    promptVersion: "v1",
    analysisMode: "SINGLE_PASS",
    totalRepoFiles: 5,
    reviewableFilesCount: 4,
    inspectedFiles: [],
    treeTruncated: false,
    ciEvidence: null,
    requiredChecks: {
      automatedTests: false,
      gitHubActionsCi: false,
    },
    warnings: [],
    generatedAt: new Date().toISOString(),
  },
};

describe("processProjectAiReview", () => {
  it("skips superseded submissions without calling the LangGraph reviewer", async () => {
    const db = {
      projectSubmission: {
        findUnique: vi.fn().mockResolvedValue(
          makeSubmission({ progress: { id: "prog-1", latestSubmissionId: "sub-2", status: "RESUBMITTED" } }),
        ),
        updateMany: vi.fn(),
        update: vi.fn(),
      },
    };
    const runGraph = vi.fn();

    await processProjectAiReview({ submissionId: "sub-1" }, { db: db as never, runGraph });
    expect(runGraph).not.toHaveBeenCalled();
    expect(db.projectSubmission.updateMany).not.toHaveBeenCalled();
  });

  it("marks unverified submissions as SKIPPED_UNVERIFIED without calling LangGraph", async () => {
    const db = {
      projectSubmission: {
        findUnique: vi.fn().mockResolvedValue(
          makeSubmission({ repoVerificationStatus: "UNVERIFIED_UNAVAILABLE", commitSha: null }),
        ),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn(),
      },
    };
    const runGraph = vi.fn();

    await processProjectAiReview({ submissionId: "sub-1" }, { db: db as never, runGraph });
    expect(runGraph).not.toHaveBeenCalled();
    expect(db.projectSubmission.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ aiReviewStatus: "SKIPPED_UNVERIFIED" }),
      }),
    );
  });

  it("persists COMPLETED AI review report and passes prior decisionNote on resubmissions", async () => {
    const db = {
      projectSubmission: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce(makeSubmission({ version: 2, status: "RESUBMITTED" }))
          .mockResolvedValueOnce({ progress: { latestSubmissionId: "sub-1" } }),
        findFirst: vi.fn().mockResolvedValue({ decisionNote: "Add responsive mobile styles." }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn().mockResolvedValue({ id: "sub-1" }),
      },
    };
    const runGraph = vi.fn().mockResolvedValue(sampleReport);

    await processProjectAiReview({ submissionId: "sub-1" }, { db: db as never, runGraph });

    expect(runGraph).toHaveBeenCalledWith(
      expect.objectContaining({
        version: 2,
        previousDecisionNote: "Add responsive mobile styles.",
      }),
      expect.any(Object),
    );
    expect(db.projectSubmission.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "sub-1" },
        data: expect.objectContaining({
          aiReviewStatus: "COMPLETED",
          aiReviewVerdict: "LOOKS_CLEAR",
        }),
      }),
    );
  });

  it("resets status to QUEUED and rethrows retryable errors for OutboxJob backoff", async () => {
    const db = {
      projectSubmission: {
        findUnique: vi.fn().mockResolvedValue(makeSubmission()),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn(),
      },
    };
    const runGraph = vi.fn().mockRejectedValue(new AiReviewRequestError("Rate limit 429", true, 5000));

    await expect(
      processProjectAiReview({ submissionId: "sub-1" }, { db: db as never, runGraph }),
    ).rejects.toBeInstanceOf(AiReviewRequestError);

    expect(db.projectSubmission.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ aiReviewStatus: "QUEUED" }),
      }),
    );
  });

  it("marks status FAILED and throws NonRetryableAiReviewError on permanent failure", async () => {
    const db = {
      projectSubmission: {
        findUnique: vi.fn().mockResolvedValue(makeSubmission()),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn(),
      },
    };
    const runGraph = vi.fn().mockRejectedValue(new AiReviewRequestError("Invalid schema response", false, 400));

    await expect(
      processProjectAiReview({ submissionId: "sub-1" }, { db: db as never, runGraph }),
    ).rejects.toBeInstanceOf(NonRetryableAiReviewError);

    expect(db.projectSubmission.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ aiReviewStatus: "FAILED" }),
      }),
    );
  });
});
