import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AssessmentQuestion, TranscriptSection } from "../../types/assessment";

const { prismaMock, triggerOutboxProcessingMock } = vi.hoisted(() => ({
  prismaMock: {
    path: {
      findUnique: vi.fn(),
    },
    resourceAssessment: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    $queryRaw: vi.fn(),
  },
  triggerOutboxProcessingMock: vi.fn(),
}));

vi.mock("../../lib/prisma", () => ({
  prisma: prismaMock,
}));

vi.mock("../../services/outboxRunner", () => ({
  triggerOutboxProcessing: triggerOutboxProcessingMock,
}));

import { approveAllQuestions, listPathAssessments } from "./assessmentAdminController";

const createMockResponse = () => {
  const res: Record<string, unknown> = {
    statusCode: 200,
    body: null as unknown,
  };
  res.set = vi.fn().mockReturnValue(res);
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

const sampleSections: TranscriptSection[] = [
  { id: "sec-1", sequence: 0, startMs: 0, endMs: 60_000, text: "React hooks overview." },
];

const makeBankQuestion = (
  id: string,
  aiStatus: "PASSED" | "FAILED",
  reviewStatus: "PENDING" | "APPROVED" | "REJECTED",
): AssessmentQuestion => ({
  id,
  primaryTechnology: "React",
  relatedTechnologies: [],
  difficulty: "EASY",
  type: "CONCEPTUAL_MCQ",
  prompt: `Question ${id}?`,
  codeSnippet: null,
  options: [
    { id: `${id}-a`, text: `Option A ${id}` },
    { id: `${id}-b`, text: `Option B ${id}` },
    { id: `${id}-c`, text: `Option C ${id}` },
    { id: `${id}-d`, text: `Option D ${id}` },
  ],
  correctOptionId: `${id}-a`,
  explanation: "Verified explanation.",
  evidence: [{ sectionId: "sec-1", startMs: 1000, endMs: 5000 }],
  aiValidation: {
    status: aiStatus,
    grounded: aiStatus === "PASSED",
    answerCorrect: aiStatus === "PASSED",
    difficultyAppropriate: aiStatus === "PASSED",
    technologyAppropriate: aiStatus === "PASSED",
    unambiguous: aiStatus === "PASSED",
    issues: aiStatus === "PASSED" ? [] : ["Bad"],
  },
  adminReview: { status: reviewStatus },
  generation: {
    provider: "groq",
    generatorModel: "llama",
    validatorModel: "llama",
    promptVersion: "v4",
    generatedAt: "2026-12-10T00:00:00Z",
    fingerprint: `fp-${id}`,
  },
});

describe("assessmentAdminController", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("approveAllQuestions skips REJECTED and non-PASSED questions and guards updates against concurrent edits", async () => {
    const bank = [
      makeBankQuestion("q-pass", "PASSED", "PENDING"),
      makeBankQuestion("q-rejected", "PASSED", "REJECTED"),
      makeBankQuestion("q-ai-fail", "FAILED", "PENDING"),
    ];
    const updatedAt = new Date("2026-12-15T10:00:00Z");

    prismaMock.resourceAssessment.findUnique.mockResolvedValue({
      id: "assess-1",
      status: "REVIEW_REQUIRED",
      updatedAt,
      nodeTechnologies: ["React"],
      transcriptSectionsJson: sampleSections,
      questionBankJson: bank,
    });
    prismaMock.resourceAssessment.updateMany.mockResolvedValueOnce({ count: 1 });

    const res = createMockResponse();
    await approveAllQuestions(
      { user: { sub: "admin-1" }, params: { assessmentId: "assess-1" } } as unknown as Request,
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.approvedCount).toBe(1);
    const updateCall = prismaMock.resourceAssessment.updateMany.mock.calls[0]?.[0];
    expect(updateCall.where).toMatchObject({ id: "assess-1", updatedAt });
    const savedBank = updateCall.data.questionBankJson as AssessmentQuestion[];
    expect(savedBank.find((q) => q.id === "q-pass")?.adminReview.status).toBe("APPROVED");
    expect(savedBank.find((q) => q.id === "q-rejected")?.adminReview.status).toBe("REJECTED");
    expect(savedBank.find((q) => q.id === "q-ai-fail")?.adminReview.status).toBe("PENDING");

    prismaMock.resourceAssessment.updateMany.mockResolvedValueOnce({ count: 0 });
    const conflictRes = createMockResponse();
    await approveAllQuestions(
      { user: { sub: "admin-1" }, params: { assessmentId: "assess-1" } } as unknown as Request,
      conflictRes,
    );
    expect(conflictRes.statusCode).toBe(409);
    expect(conflictRes.body.code).toBe("CONCURRENT_MODIFICATION");
  });

  it("listPathAssessments queries only outbox jobs belonging to assessments in the path", async () => {
    prismaMock.path.findUnique.mockResolvedValue({
      id: "path-1",
      title: "Frontend Path",
      pathNodes: [
        {
          order: 1,
          node: {
            id: "node-1",
            nodeType: "LESSON",
            title: "React Basics",
            icon: "code",
            technologies: ["React"],
            resources: [{ id: "res-1", title: "Video 1", url: "https://video.test/1", type: "VIDEO", isPrimary: true }],
          },
        },
      ],
    });
    prismaMock.resourceAssessment.findMany.mockResolvedValue([
      {
        id: "assess-1",
        resourceId: "res-1",
        status: "GENERATING",
        bankRevision: 1,
        transcriptFormat: "VTT",
        sourceName: "React.vtt",
        publishedAt: null,
        generationError: null,
        transcriptSectionsJson: sampleSections,
        nodeTechnologies: ["React"],
        questionBankJson: [],
      },
    ]);
    prismaMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        status: "PROCESSING",
        attempts: 1,
        maxAttempts: 5,
        lastError: null,
        availableAt: new Date("2026-12-15T10:00:00Z"),
        lockedAt: new Date("2026-12-15T10:00:00Z"),
        payload: { assessmentId: "assess-1" },
      },
    ]);

    const res = createMockResponse();
    await listPathAssessments({ params: { pathId: "path-1" } } as unknown as Request, res);

    expect(res.statusCode).toBe(200);
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
    const nodes = res.body.nodes as Array<{ videos: Array<{ assessment: { generationJob: { id: string } | null } }> }>;
    expect(nodes[0]?.videos[0]?.assessment?.generationJob?.id).toBe("job-1");
  });
});
