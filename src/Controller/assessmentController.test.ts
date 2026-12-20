import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    resourceAssessment: {
      findUnique: vi.fn(),
    },
    userPath: {
      findFirst: vi.fn(),
    },
    assessmentAttempt: {
      findUnique: vi.fn(),
      create: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
  },
}));

vi.mock("../lib/prisma", () => ({
  prisma: prismaMock,
}));

vi.mock("../services/outboxRunner", () => ({
  triggerOutboxProcessing: vi.fn(),
}));

import { startAssessmentStage } from "./assessmentController";

const createMockResponse = () => {
  const res: Record<string, unknown> = {
    statusCode: 200,
    body: null as unknown,
  };
  res.status = vi.fn().mockImplementation((code: number) => {
    res.statusCode = code;
    return res;
  });
  res.json = vi.fn().mockImplementation((payload: unknown) => {
    res.body = payload;
    return res;
  });
  return res as unknown as Response & { statusCode: number; body: Record<string, unknown> };
};

describe("assessmentController startAssessmentStage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("recovers from P2002 race condition by loading and resuming the winning attempt", async () => {
    prismaMock.resourceAssessment.findUnique.mockResolvedValue({
      id: "assess-1",
      nodeId: "node-1",
      resourceId: "res-1",
      status: "PUBLISHED",
      bankRevision: 1,
      resourceUrlSnapshot: "https://video.test/1",
      nodeTechnologies: ["React"],
    });
    prismaMock.userPath.findFirst.mockResolvedValue({
      id: "up-1",
      path: {
        pathNodes: [
          {
            order: 1,
            node: {
              id: "node-1",
              nodeType: "LESSON",
              title: "React Basics",
              icon: "code",
              technologies: ["React"],
              resources: [
                { id: "res-1", title: "Video 1", url: "https://video.test/1", type: "VIDEO", isPrimary: true },
              ],
            },
          },
        ],
      },
      nodes: [{ id: "np-1", nodeId: "node-1", status: "ACTIVE" }],
    });
    prismaMock.assessmentAttempt.findUnique.mockResolvedValue(null);
    prismaMock.assessmentAttempt.create.mockRejectedValue({ code: "P2002" });
    prismaMock.assessmentAttempt.findUniqueOrThrow.mockResolvedValue({
      id: "attempt-1",
      bankRevision: 1,
      stageAttempts: [
        {
          id: "stage-1",
          status: "IN_PROGRESS",
          difficulty: "EASY",
          attemptNumber: 1,
          totalQuestions: 10,
          requiredCorrect: 7,
          questionSetJson: [],
          integrityViolationCount: 0,
        },
      ],
    });

    const res = createMockResponse();
    await startAssessmentStage(
      {
        user: { sub: "student-1" },
        params: { assessmentId: "assess-1" },
        body: {
          integrityModeAccepted: true,
          clientCapabilities: { desktop: true, fullscreen: true, visibilityApi: true },
        },
      } as unknown as Request,
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(prismaMock.assessmentAttempt.findUniqueOrThrow).toHaveBeenCalledTimes(1);
    expect(res.body).toMatchObject({
      stageAttemptId: "stage-1",
      resumed: true,
      difficulty: "EASY",
    });
  });
});
