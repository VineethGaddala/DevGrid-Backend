import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AssessmentQuestion, TranscriptSection } from "../types/assessment";
import { validateQuestionStructure } from "./questionBankService";

const {
  prismaMock,
  generateQuestionCandidatesMock,
  validateQuestionCandidatesMock,
} = vi.hoisted(() => ({
  prismaMock: {
    resourceAssessment: {
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    learningResource: {
      findUnique: vi.fn(),
    },
    $transaction: vi.fn(),
  },
  generateQuestionCandidatesMock: vi.fn(),
  validateQuestionCandidatesMock: vi.fn(),
}));

vi.mock("../lib/prisma", () => ({
  prisma: prismaMock,
}));

vi.mock("./groqAssessmentService", async () => {
  const actual = await vi.importActual<typeof import("./groqAssessmentService")>("./groqAssessmentService");
  return {
    ...actual,
    getGroqAssessmentConfig: () => ({
      apiKey: "test-groq-key",
      generatorModel: "llama-gen",
      validatorModel: "llama-val",
    }),
    generateQuestionCandidates: generateQuestionCandidatesMock,
    validateQuestionCandidates: validateQuestionCandidatesMock,
  };
});

import { processAssessmentGeneration, selectGenerationSections } from "./assessmentGenerationService";

const makeSections = (count: number): TranscriptSection[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `sec-${index}`,
    sequence: index,
    startMs: index * 60_000,
    endMs: (index + 1) * 60_000,
    text: `Section ${index} content covering React state.`,
  }));

const makeApprovedSeedQuestion = (
  id: string,
  difficulty: AssessmentQuestion["difficulty"],
  index: number,
): AssessmentQuestion => ({
  id,
  primaryTechnology: "React",
  relatedTechnologies: [],
  difficulty,
  type: index < 3 ? "DEBUGGING_MCQ" : "CONCEPTUAL_MCQ",
  prompt: `Seed prompt ${id} ${difficulty}?`,
  codeSnippet: null,
  options: [
    { id: `${id}-o1`, text: `Option A ${id}` },
    { id: `${id}-o2`, text: `Option B ${id}` },
    { id: `${id}-o3`, text: `Option C ${id}` },
    { id: `${id}-o4`, text: `Option D ${id}` },
  ],
  correctOptionId: `${id}-o1`,
  explanation: "Grounded in transcript.",
  evidence: [{ sectionId: "sec-0", startMs: 1000, endMs: 5000 }],
  aiValidation: {
    status: "PASSED",
    grounded: true,
    answerCorrect: true,
    difficultyAppropriate: true,
    technologyAppropriate: true,
    unambiguous: true,
    issues: [],
  },
  adminReview: { status: "PENDING" },
  generation: {
    provider: "groq",
    generatorModel: "llama-gen",
    validatorModel: "llama-val",
    promptVersion: "v4",
    generatedAt: "2026-12-10T00:00:00Z",
    fingerprint: `fp-${id}`,
  },
});

describe("assessmentGenerationService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.resourceAssessment.update.mockResolvedValue({});
    prismaMock.resourceAssessment.updateMany.mockResolvedValue({ count: 1 });
  });

  it("selectGenerationSections partitions sections into contiguous chronological slices and bounds oversized text", () => {
    const sections = makeSections(9);

    expect(selectGenerationSections(sections, 50_000, 0, 3).map((s) => s.id)).toEqual(["sec-0", "sec-1", "sec-2"]);
    expect(selectGenerationSections(sections, 50_000, 1, 3).map((s) => s.id)).toEqual(["sec-3", "sec-4", "sec-5"]);
    expect(selectGenerationSections(sections, 50_000, 2, 3).map((s) => s.id)).toEqual(["sec-6", "sec-7", "sec-8"]);

    const oversized: TranscriptSection[] = [
      { id: "sec-big", sequence: 0, startMs: 0, endMs: 60_000, text: "x".repeat(500) },
    ];
    const clipped = selectGenerationSections(oversized, 120, 0, 1);
    expect(clipped).toHaveLength(1);
    expect(clipped[0]?.text.length).toBe(120);
  });

  it("validateQuestionStructure rejects duplicate answer option text differing only by case/whitespace", () => {
    const question = makeApprovedSeedQuestion("q-dup", "EASY", 0);
    question.options[1] = { id: "q-dup-o2", text: "  option a q-dup  " };

    const issues = validateQuestionStructure(question, ["React"], makeSections(1));
    expect(issues).toContain("Question q-dup has duplicate answer option text.");
  });

  it("processAssessmentGeneration filters duplicate-option candidates before validation and respects concurrent transcriptHash changes", async () => {
    const existingBank: AssessmentQuestion[] = [
      ...Array.from({ length: 9 }, (_, i) => makeApprovedSeedQuestion(`e-${i}`, "EASY", i)),
      ...Array.from({ length: 10 }, (_, i) => makeApprovedSeedQuestion(`m-${i}`, "MEDIUM", i)),
      ...Array.from({ length: 10 }, (_, i) => makeApprovedSeedQuestion(`a-${i}`, "ADVANCED", i)),
    ];

    const sections = makeSections(3);
    prismaMock.resourceAssessment.findUnique
      .mockResolvedValueOnce({
        id: "assess-1",
        resourceId: "res-1",
        nodeId: "node-1",
        resourceUrlSnapshot: "https://video.test/react",
        status: "GENERATION_QUEUED",
        transcriptHash: "hash-1",
        transcriptSectionsJson: sections,
        nodeTechnologies: ["React"],
        questionBankJson: existingBank,
      })
      .mockResolvedValueOnce({
        status: "GENERATING",
        transcriptHash: "hash-1",
        questionBankJson: existingBank,
      })
      .mockResolvedValueOnce({
        status: "GENERATING",
        transcriptHash: "hash-1",
        questionBankJson: existingBank,
      })
      .mockResolvedValueOnce({
        status: "GENERATING",
        transcriptHash: "hash-1",
        questionBankJson: existingBank,
      })
      .mockResolvedValueOnce({
        status: "GENERATING",
        transcriptHash: "hash-1",
        questionBankJson: existingBank,
      });

    prismaMock.learningResource.findUnique.mockResolvedValue({
      id: "res-1",
      type: "VIDEO",
      url: "https://video.test/react",
      node: { id: "node-1" },
    });

    // Return a candidate with duplicate options; local guard should reject it before Groq validation runs.
    generateQuestionCandidatesMock.mockResolvedValueOnce([
      {
        primaryTechnology: "React",
        relatedTechnologies: [],
        difficulty: "EASY",
        type: "CONCEPTUAL_MCQ",
        prompt: "What hook stores state across renders?",
        codeSnippet: null,
        options: [{ text: "useState" }, { text: " useState " }, { text: "useMemo" }, { text: "useRef" }],
        correctOptionIndex: 0,
        explanation: "useState stores state.",
        evidenceSectionIds: ["sec-0"],
      },
    ]);

    prismaMock.$transaction.mockImplementationOnce(async (cb: (tx: typeof prismaMock) => Promise<unknown>) =>
      cb({
        ...prismaMock,
        resourceAssessment: {
          ...prismaMock.resourceAssessment,
          findUnique: vi.fn().mockResolvedValue({
            status: "GENERATING",
            transcriptHash: "hash-new-concurrent",
            questionBankJson: existingBank,
          }),
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
      } as never),
    );

    await processAssessmentGeneration({ assessmentId: "assess-1", transcriptHash: "hash-1" });

    // Because duplicate-option candidate was dropped locally, validator was not called with invalid garbage.
    expect(validateQuestionCandidatesMock).not.toHaveBeenCalled();
    // Stale transcriptHash triggered StaleAssessmentGenerationError cleanly without marking the row FAILED.
    expect(prismaMock.resourceAssessment.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });
});
