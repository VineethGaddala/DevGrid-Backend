import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  prismaMock,
  processAssessmentGenerationMock,
  processProjectAiReviewMock,
  processProjectAuthenticityCheckMock,
} = vi.hoisted(() => ({
  prismaMock: {
    outboxJob: {
      updateMany: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    notification: {
      findUnique: vi.fn(),
    },
    resourceAssessment: {
      updateMany: vi.fn(),
    },
    projectSubmission: {
      updateMany: vi.fn(),
    },
  },
  processAssessmentGenerationMock: vi.fn(),
  processProjectAiReviewMock: vi.fn(),
  processProjectAuthenticityCheckMock: vi.fn(),
}));

vi.mock("../lib/prisma", () => ({
  prisma: prismaMock,
}));

vi.mock("./assessmentGenerationService", () => ({
  processAssessmentGeneration: processAssessmentGenerationMock,
}));

vi.mock("./aiCodeReview/projectAiReviewService", async () => {
  const actual = await vi.importActual<typeof import("./aiCodeReview/projectAiReviewService")>(
    "./aiCodeReview/projectAiReviewService",
  );
  return {
    ...actual,
    processProjectAiReview: processProjectAiReviewMock,
  };
});

vi.mock("./repoAuthenticity/projectAuthenticityService", async () => {
  const actual = await vi.importActual<typeof import("./repoAuthenticity/projectAuthenticityService")>(
    "./repoAuthenticity/projectAuthenticityService",
  );
  return {
    ...actual,
    processProjectAuthenticityCheck: processProjectAuthenticityCheckMock,
  };
});

vi.mock("web-push", () => ({
  default: {
    setVapidDetails: vi.fn(),
    sendNotification: vi.fn(),
  },
}));

import { NonRetryableAiReviewError } from "./aiCodeReview/projectAiReviewService";
import { processOutboxBatch } from "./notificationService";
import { NonRetryableAuthenticityError } from "./repoAuthenticity/projectAuthenticityService";

describe("notificationService processOutboxBatch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.outboxJob.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.outboxJob.update.mockResolvedValue({});
    prismaMock.notification.findUnique.mockResolvedValue(null);
    prismaMock.resourceAssessment.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.projectSubmission.updateMany.mockResolvedValue({ count: 1 });
  });

  it("prioritizes PUSH_NOTIFICATION then PROJECT_AUTHENTICITY_CHECK ahead of bounded LLM jobs", async () => {
    const executionOrder: string[] = [];

    prismaMock.notification.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
      executionOrder.push(`PUSH:${where.id}`);
      return null;
    });
    processProjectAuthenticityCheckMock.mockImplementation(async ({ submissionId }: { submissionId: string }) => {
      executionOrder.push(`AUTH:${submissionId}`);
    });
    processProjectAiReviewMock.mockImplementation(async ({ submissionId }: { submissionId: string }) => {
      executionOrder.push(`AI:${submissionId}`);
    });

    prismaMock.outboxJob.findMany
      .mockResolvedValueOnce([
        { id: "job-push", type: "PUSH_NOTIFICATION", payload: { notificationId: "notif-1" }, attempts: 0, maxAttempts: 5 },
      ])
      .mockResolvedValueOnce([
        { id: "job-auth", type: "PROJECT_AUTHENTICITY_CHECK", payload: { submissionId: "sub-1" }, attempts: 0, maxAttempts: 5 },
      ])
      .mockResolvedValueOnce([
        { id: "job-ai", type: "PROJECT_AI_REVIEW", payload: { submissionId: "sub-1" }, attempts: 0, maxAttempts: 5 },
      ]);

    await processOutboxBatch(20);

    expect(prismaMock.outboxJob.findMany).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        take: 3,
      }),
    );
    expect(executionOrder).toEqual(["PUSH:notif-1", "AUTH:sub-1", "AI:sub-1"]);
  });

  it("marks OutboxJob FAILED immediately on NonRetryableAiReviewError and NonRetryableAuthenticityError", async () => {
    processProjectAiReviewMock.mockRejectedValueOnce(new NonRetryableAiReviewError("Permanent schema failure"));
    processProjectAuthenticityCheckMock.mockRejectedValueOnce(new NonRetryableAuthenticityError("Missing repository"));

    prismaMock.outboxJob.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: "job-auth", type: "PROJECT_AUTHENTICITY_CHECK", payload: { submissionId: "sub-2" }, attempts: 0, maxAttempts: 5 },
      ])
      .mockResolvedValueOnce([
        { id: "job-ai", type: "PROJECT_AI_REVIEW", payload: { submissionId: "sub-1" }, attempts: 0, maxAttempts: 5 },
      ]);

    await processOutboxBatch(10);

    expect(prismaMock.outboxJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "job-auth" },
        data: expect.objectContaining({ status: "FAILED", lastError: "Missing repository" }),
      }),
    );
    expect(prismaMock.outboxJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "job-ai" },
        data: expect.objectContaining({ status: "FAILED", lastError: "Permanent schema failure" }),
      }),
    );
  });

  it("marks ResourceAssessment FAILED when ASSESSMENT_GENERATION exhausts maxAttempts on a non-Groq error", async () => {
    processAssessmentGenerationMock.mockRejectedValueOnce(new Error("Unexpected parser failure"));

    prismaMock.outboxJob.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: "job-gen",
          type: "ASSESSMENT_GENERATION",
          payload: { assessmentId: "assess-1", transcriptHash: "hash-1" },
          attempts: 4,
          maxAttempts: 5,
        },
      ]);

    await processOutboxBatch(10);

    expect(prismaMock.outboxJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "job-gen" },
        data: expect.objectContaining({ status: "FAILED", lastError: "Unexpected parser failure" }),
      }),
    );
    expect(prismaMock.resourceAssessment.updateMany).toHaveBeenCalledWith({
      where: { id: "assess-1", status: { in: ["GENERATION_QUEUED", "GENERATING"] } },
      data: { status: "FAILED", generationError: "Unexpected parser failure" },
    });
  });
});
