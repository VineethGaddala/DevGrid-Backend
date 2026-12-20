import { describe, expect, it, vi } from "vitest";
import type { GitHubHttpClient } from "../githubRepoService";
import { runProjectAiReviewGraph, type ReviewLlmClient } from "./reviewGraph";
import type { AiCodeReviewConfig, ReviewGraphInput } from "./reviewSchemas";

const SHA = "d".repeat(40);

const baseConfig: AiCodeReviewConfig = {
  apiKey: "test-key",
  model: "openai/gpt-oss-120b",
  timeoutMs: 30_000,
  singlePassMaxChars: 1000,
  maxTotalChars: 10_000,
  maxFiles: 10,
  maxSingleFileChars: 2000,
};

const baseInput: ReviewGraphInput = {
  submissionId: "sub-1",
  version: 2,
  repoOwner: "student-dev",
  repoName: "task-manager",
  branchName: "main",
  commitSha: SHA,
  liveUrl: "https://task-app.example.com",
  studentNotes: "Added auth middleware and tests.",
  previousDecisionNote: "Add server-side input validation.",
  projectSpec: {
    id: "proj-1",
    title: "MERN Task Manager",
    stage: "FS_0",
    description: "Build a task manager",
    problemStatement: "Track tasks securely",
    learningObjectives: ["Auth", "Validation"],
    functionalRequirements: ["Create and filter tasks"],
    technicalRequirements: ["Input validation", "CI tests"],
    constraints: ["No secrets"],
    expectedDeliverables: ["Public repo"],
    evaluationRubric: [
      {
        key: "input-validation",
        title: "Input Validation",
        dimension: "INPUT_VALIDATION",
        description: "Validate user payloads.",
        required: true,
      },
      {
        key: "testing",
        title: "Testing",
        dimension: "TESTING",
        description: "Automated tests exist.",
        required: false,
      },
    ],
    requiresAutomatedTests: true,
    requiresGitHubActionsEvidence: true,
  },
};

describe("runProjectAiReviewGraph", () => {
  it("runs single-pass LangGraph workflow, strips hallucinated file paths, and preserves valid evidence", async () => {
    const httpClient: GitHubHttpClient = {
      get: async <T = unknown>(url: string) => {
        if (url.includes("/git/trees/")) {
          return {
            data: {
              truncated: false,
              tree: [
                { path: "README.md", type: "blob", size: 120 },
                { path: ".github/workflows/ci.yml", type: "blob", size: 150 },
                { path: "src/server.ts", type: "blob", size: 300 },
                { path: "src/server.test.ts", type: "blob", size: 220 },
              ],
            } as T,
          };
        }
        if (url.includes("/actions/runs")) {
          return {
            data: {
              total_count: 1,
              workflow_runs: [{ name: "CI", status: "completed", conclusion: "success", html_url: "https://github.com/student-dev/task-manager/actions/runs/1" }],
            } as T,
          };
        }
        return { data: "console.log('ok');" as T };
      },
    };

    const summarizeBatch = vi.fn();
    const evaluateSubmission = vi.fn().mockResolvedValue({
      verdict: "LOOKS_CLEAR",
      summary: "Clean implementation with input validation and CI.",
      rubricEvaluations: [
        {
          criterionKey: "input-validation",
          criterionTitle: "Input Validation",
          status: "MET",
          rationale: "Validated in server.ts",
          evidencePaths: ["src/server.ts", "src/nonexistent-hallucination.ts"],
        },
      ],
      strengths: ["Clear structure"],
      improvementSuggestions: [
        {
          severity: "LOW",
          category: "TESTING",
          title: "Add unit tests",
          detail: "Add endpoint integration tests.",
          filePath: "fake/path.ts",
        },
      ],
      securityAndQualityFlags: [],
      previousFeedbackStatus: "ADDRESSED",
      previousFeedbackSummary: "Input validation was added.",
    });

    const llmClient: ReviewLlmClient = { summarizeBatch, evaluateSubmission };
    const report = await runProjectAiReviewGraph(baseInput, { httpClient, llmClient, config: baseConfig });

    expect(summarizeBatch).not.toHaveBeenCalled();
    expect(evaluateSubmission).toHaveBeenCalledTimes(1);
    expect(report.verdict).toBe("LOOKS_CLEAR");
    expect(report.metadata.analysisMode).toBe("SINGLE_PASS");
    expect(report.rubricEvaluations[0]?.evidencePaths).toEqual(["src/server.ts"]);
    expect(report.rubricEvaluations[1]).toMatchObject({
      criterionKey: "testing",
      status: "UNABLE_TO_VERIFY",
    });
    expect(report.improvementSuggestions[0]?.filePath).toBeNull();
    expect(report.metadata.warnings.some((w) => w.includes("unverified file path"))).toBe(true);
  });

  it("short-circuits to INCOMPLETE when repository has no reviewable files", async () => {
    const httpClient: GitHubHttpClient = {
      get: async <T = unknown>(url: string) => {
        if (url.includes("/git/trees/")) {
          return { data: { truncated: false, tree: [{ path: "logo.png", type: "blob", size: 500 }] } as T };
        }
        return { data: { total_count: 0, workflow_runs: [] } as T };
      },
    };
    const llmClient: ReviewLlmClient = {
      summarizeBatch: vi.fn(),
      evaluateSubmission: vi.fn(),
    };

    const report = await runProjectAiReviewGraph(baseInput, { httpClient, llmClient, config: baseConfig });
    expect(report.verdict).toBe("INCOMPLETE");
    expect(report.metadata.analysisMode).toBe("EMPTY_REPO");
    expect(llmClient.evaluateSubmission).not.toHaveBeenCalled();
  });

  it("routes through summarizeBatches (MAP_REDUCE) for large repos and downgrades LOOKS_CLEAR when required criteria or CI fail", async () => {
    const httpClient: GitHubHttpClient = {
      get: async <T = unknown>(url: string) => {
        if (url.includes("/git/trees/")) {
          return {
            data: {
              truncated: false,
              tree: [
                { path: "README.md", type: "blob", size: 700 },
                { path: "src/app.ts", type: "blob", size: 700 },
                { path: "src/routes.ts", type: "blob", size: 700 },
              ],
            } as T,
          };
        }
        if (url.includes("/actions/runs")) {
          return { data: { total_count: 0, workflow_runs: [] } as T };
        }
        return { data: "x".repeat(600) as T };
      },
    };

    const summarizeBatch = vi.fn().mockResolvedValue({
      moduleHighlights: ["Express routes found"],
      potentialIssues: [],
      securityAndQualityFlags: [],
    });
    const evaluateSubmission = vi.fn().mockResolvedValue({
      verdict: "LOOKS_CLEAR",
      summary: "Looks mostly done.",
      rubricEvaluations: [
        {
          criterionKey: "input-validation",
          criterionTitle: "Input Validation",
          status: "NOT_MET",
          rationale: "No input validation found.",
          evidencePaths: ["src/routes.ts"],
        },
        {
          criterionKey: "testing",
          criterionTitle: "Testing",
          status: "MET",
          rationale: "Tests present.",
          evidencePaths: [],
        },
      ],
      strengths: [],
      improvementSuggestions: [],
      securityAndQualityFlags: [],
      previousFeedbackStatus: "NOT_ADDRESSED",
      previousFeedbackSummary: "Validation still missing.",
    });

    const report = await runProjectAiReviewGraph(baseInput, {
      httpClient,
      llmClient: { summarizeBatch, evaluateSubmission },
      config: baseConfig,
    });

    expect(summarizeBatch).toHaveBeenCalled();
    expect(report.metadata.analysisMode).toBe("MAP_REDUCE");
    expect(report.verdict).toBe("NEEDS_ATTENTION");
    expect(report.securityAndQualityFlags.some((flag) => flag.includes(".github/workflows"))).toBe(true);
    expect(report.securityAndQualityFlags.some((flag) => flag.includes("unit or integration tests"))).toBe(true);
  });

  it("preserves LOOKS_CLEAR and skips test/CI checks for beginner projects when optional flags are false", async () => {
    const actionsSpy = vi.fn();
    const httpClient: GitHubHttpClient = {
      get: async <T = unknown>(url: string) => {
        if (url.includes("/actions/runs")) {
          actionsSpy();
        }
        if (url.includes("/git/trees/")) {
          return {
            data: {
              truncated: false,
              tree: [
                { path: "README.md", type: "blob", size: 200 },
                { path: "src/App.tsx", type: "blob", size: 400 },
              ],
            } as T,
          };
        }
        return { data: "export default function App() { return null; }" as T };
      },
    };

    const beginnerInput: ReviewGraphInput = {
      ...baseInput,
      version: 1,
      previousDecisionNote: null,
      projectSpec: {
        ...baseInput.projectSpec,
        title: "Beginner React Portfolio",
        evaluationRubric: [
          {
            key: "react-implementation",
            title: "React Implementation",
            dimension: "REACT_IMPLEMENTATION",
            description: "Clean components.",
            required: true,
          },
        ],
        requiresAutomatedTests: false,
        requiresGitHubActionsEvidence: false,
      },
    };

    const evaluateSubmission = vi.fn().mockResolvedValue({
      verdict: "LOOKS_CLEAR",
      summary: "Clean beginner portfolio.",
      rubricEvaluations: [
        {
          criterionKey: "react-implementation",
          criterionTitle: "React Implementation",
          status: "MET",
          rationale: "Modular component layout.",
          evidencePaths: ["src/App.tsx"],
        },
      ],
      strengths: ["Clean React component"],
      improvementSuggestions: [],
      securityAndQualityFlags: [],
      previousFeedbackStatus: "NOT_APPLICABLE",
      previousFeedbackSummary: null,
    });

    const report = await runProjectAiReviewGraph(beginnerInput, {
      httpClient,
      llmClient: { summarizeBatch: vi.fn(), evaluateSubmission },
      config: baseConfig,
    });

    expect(actionsSpy).not.toHaveBeenCalled();
    expect(report.verdict).toBe("LOOKS_CLEAR");
    expect(report.securityAndQualityFlags).toEqual([]);
    expect(report.metadata.requiredChecks).toEqual({
      automatedTests: false,
      gitHubActionsCi: false,
    });
  });

  it("downgrades LOOKS_CLEAR when a required rubric criterion is PARTIALLY_MET or UNABLE_TO_VERIFY", async () => {
    const httpClient: GitHubHttpClient = {
      get: async <T = unknown>(url: string) => {
        if (url.includes("/git/trees/")) {
          return {
            data: {
              truncated: false,
              tree: [
                { path: "README.md", type: "blob", size: 200 },
                { path: "src/app.test.ts", type: "blob", size: 300 },
                { path: ".github/workflows/ci.yml", type: "blob", size: 250 },
              ],
            } as T,
          };
        }
        if (url.includes("/actions/runs")) {
          return {
            data: {
              total_count: 1,
              workflow_runs: [
                {
                  id: 10,
                  name: "CI",
                  status: "completed",
                  conclusion: "success",
                  head_sha: SHA,
                  html_url: "https://github.com/student-dev/task-manager/actions/runs/10",
                  created_at: "2026-12-10T10:00:00Z",
                },
              ],
            } as T,
          };
        }
        return { data: "import { describe, it, expect } from 'vitest'; describe('ok', () => it('passes', () => expect(1).toBe(1)));" as T };
      },
    };

    const evaluateSubmission = vi.fn().mockResolvedValue({
      verdict: "LOOKS_CLEAR",
      summary: "All seems fine.",
      rubricEvaluations: [
        {
          criterionKey: "input-validation",
          criterionTitle: "Input Validation",
          status: "UNABLE_TO_VERIFY",
          rationale: "Need deeper inspection of request validation.",
          evidencePaths: [],
        },
        {
          criterionKey: "testing",
          criterionTitle: "Testing",
          status: "MET",
          rationale: "Tests present.",
          evidencePaths: ["src/app.test.ts"],
        },
      ],
      strengths: ["CI configured"],
      improvementSuggestions: [],
      securityAndQualityFlags: [],
      previousFeedbackStatus: "ADDRESSED",
      previousFeedbackSummary: "Checked.",
    });

    const report = await runProjectAiReviewGraph(baseInput, {
      httpClient,
      llmClient: { summarizeBatch: vi.fn(), evaluateSubmission },
      config: baseConfig,
    });

    expect(report.verdict).toBe("NEEDS_ATTENTION");
  });
});
