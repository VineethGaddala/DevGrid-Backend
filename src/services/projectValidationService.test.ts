import { describe, expect, it } from "vitest";
import {
  normalizePathProjectsInput,
  normalizeProjectInput,
  normalizeSupportedStage,
  ProjectValidationError,
  validateOptionalLiveUrl,
} from "./projectValidationService";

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
    expect(normalized.evaluationRubric[0]?.key).toBe("api-design");
    expect(normalized.evaluationRubric[0]?.required).toBe(true);
  });

  it("rejects invalid live URLs pointing to non-HTTPS or private hosts", () => {
    expect(validateOptionalLiveUrl("")).toBeNull();
    expect(validateOptionalLiveUrl("https://myapp.vercel.app/")).toBe("https://myapp.vercel.app/");
    expect(() => validateOptionalLiveUrl("http://myapp.vercel.app")).toThrow(ProjectValidationError);
    expect(() => validateOptionalLiveUrl("https://localhost:3000")).toThrow(ProjectValidationError);
    expect(() => validateOptionalLiveUrl("https://192.168.1.10")).toThrow(ProjectValidationError);
  });

  it("validates path-project associations and rejects duplicate projects or orders", () => {
    const id1 = "11111111-1111-4111-8111-111111111111";
    const id2 = "22222222-2222-4222-8222-222222222222";
    const nodeId = "33333333-3333-4333-8333-333333333333";

    const parsed = normalizePathProjectsInput([
      { projectId: id2, nodeId: null, order: 2, stage: "FS_1" },
      { projectId: id1, nodeId, order: 1, stage: "FS_0" },
    ]);
    expect(parsed.map((item) => item.order)).toEqual([1, 2]);

    expect(() =>
      normalizePathProjectsInput([
        { projectId: id1, nodeId: null, order: 1, stage: "FS_0" },
        { projectId: id1, nodeId: null, order: 2, stage: "FS_0" },
      ]),
    ).toThrow(ProjectValidationError);
  });
});
