import { describe, expect, it } from "vitest";
import {
  isValidUuid,
  normalizeProjectInput,
  normalizeSupportedStage,
  PROJECT_INPUT_LIMITS,
  ProjectValidationError,
  validateOptionalLiveUrl,
} from "./projectValidationService";
import { LearningNodeValidationError, normalizeLearningNodes } from "./learningNodeService";

const baseProject = {
  title: "General E-commerce Application",
  description: "Full-stack storefront",
  problemStatement: "Build a reliable online store",
  submissionInstructions: "Submit a public GitHub repo URL.",
  stage: "FS_0",
  learningObjectives: ["REST APIs", "Auth"],
  evaluationRubric: [
    {
      title: "API Design",
      dimension: "API_DESIGN",
      description: "Clean REST conventions",
    },
  ],
};

describe("projectValidationService", () => {
  it("accepts FS_0 and FS_1 and explicitly rejects FS_2", () => {
    expect(normalizeSupportedStage("FS_0")).toBe("FS_0");
    expect(normalizeSupportedStage("fs-1")).toBe("FS_1");
    expect(() => normalizeSupportedStage("FS_2")).toThrow(ProjectValidationError);
    expect(() => normalizeSupportedStage("FS-2")).toThrow(ProjectValidationError);
  });

  it("normalizes project payloads and generates valid slug & rubric keys", () => {
    const normalized = normalizeProjectInput(baseProject);
    expect(normalized.slug).toBe("general-e-commerce-application");
    expect(normalized.stage).toBe("FS_0");
    expect(normalized.requiresAutomatedTests).toBe(false);
    expect(normalized.requiresGitHubActionsEvidence).toBe(false);
    expect(normalized.evaluationRubric[0]?.key).toBe("api-design");
    expect(normalized.evaluationRubric[0]?.required).toBe(true);

    const withOptionalChecks = normalizeProjectInput({
      ...baseProject,
      requiresAutomatedTests: true,
      requiresGitHubActionsEvidence: true,
    });
    expect(withOptionalChecks.requiresAutomatedTests).toBe(true);
    expect(withOptionalChecks.requiresGitHubActionsEvidence).toBe(true);
  });

  it("rejects invalid live URLs pointing to non-HTTPS or private hosts", () => {
    expect(validateOptionalLiveUrl("")).toBeNull();
    expect(validateOptionalLiveUrl("https://myapp.vercel.app/")).toBe("https://myapp.vercel.app/");
    expect(() => validateOptionalLiveUrl("http://myapp.vercel.app")).toThrow(ProjectValidationError);
    expect(() => validateOptionalLiveUrl("https://localhost:3000")).toThrow(ProjectValidationError);
    expect(() => validateOptionalLiveUrl("https://192.168.1.10")).toThrow(ProjectValidationError);
  });

  it("validates project nodes in learning paths and rejects placing a project node first", () => {
    const proj1 = "11111111-1111-4111-8111-111111111111";
    const proj2 = "22222222-2222-4222-8222-222222222222";

    const parsed = normalizeLearningNodes([
      { nodeType: "LESSON", title: "React", technologies: ["React"], order: 1 },
      { nodeType: "PROJECT", projectId: proj1, order: 2, isProgressionRequirement: true },
      { nodeType: "PROJECT", projectId: proj2, order: 3, isProgressionRequirement: false },
    ]);
    expect(parsed.map((n) => n.nodeType)).toEqual(["LESSON", "PROJECT", "PROJECT"]);
    expect(parsed[2]?.isProgressionRequirement).toBe(false);

    // Rejects placing a PROJECT node at position 1
    expect(() =>
      normalizeLearningNodes([
        { nodeType: "PROJECT", projectId: proj1, order: 1 },
        { nodeType: "LESSON", title: "React", technologies: ["React"], order: 2 },
      ]),
    ).toThrow(LearningNodeValidationError);

    // Rejects duplicate projectId in the same path
    expect(() =>
      normalizeLearningNodes([
        { nodeType: "LESSON", title: "React", technologies: ["React"], order: 1 },
        { nodeType: "PROJECT", projectId: proj1, order: 2 },
        { nodeType: "PROJECT", projectId: proj1, order: 3 },
      ]),
    ).toThrow(LearningNodeValidationError);
  });

  it("validates UUIDs, input length/list bounds, and public https referenceResources", () => {
    expect(isValidUuid("11111111-1111-4111-8111-111111111111")).toBe(true);
    expect(isValidUuid("not-a-uuid")).toBe(false);
    expect(isValidUuid("")).toBe(false);

    expect(() =>
      normalizeProjectInput({
        ...baseProject,
        title: "a".repeat(PROJECT_INPUT_LIMITS.titleMax + 1),
      }),
    ).toThrow(ProjectValidationError);

    expect(() =>
      normalizeProjectInput({
        ...baseProject,
        learningObjectives: Array.from(
          { length: PROJECT_INPUT_LIMITS.listMaxItems + 1 },
          (_, i) => `Objective ${i + 1}`,
        ),
      }),
    ).toThrow(ProjectValidationError);

    expect(() =>
      normalizeProjectInput({
        ...baseProject,
        referenceResources: [{ title: "Local", url: "http://127.0.0.1:8080/docs", type: "DOCUMENTATION" }],
      }),
    ).toThrow(ProjectValidationError);

    expect(() =>
      normalizeProjectInput({
        ...baseProject,
        referenceResources: [{ title: "Localhost", url: "https://localhost/docs", type: "DOCUMENTATION" }],
      }),
    ).toThrow(ProjectValidationError);

    const valid = normalizeProjectInput({
      ...baseProject,
      referenceResources: [{ title: "React Docs", url: "https://react.dev/learn", type: "DOCUMENTATION" }],
    });
    expect(valid.referenceResources[0]?.url).toBe("https://react.dev/learn");
  });
});
