import { z } from "zod";
import type { GitHubActionsEvidenceResult } from "../githubRepoService";
import type { RubricCriterion } from "../../types/project";

export const AI_CODE_REVIEW_PROMPT_VERSION = "ai-code-review-v1-langgraph";

export const AiReviewVerdictSchema = z.enum(["LOOKS_CLEAR", "NEEDS_ATTENTION", "INCOMPLETE"]);
export type AiReviewVerdict = z.infer<typeof AiReviewVerdictSchema>;

export const RubricEvalStatusSchema = z.enum(["MET", "PARTIALLY_MET", "NOT_MET", "UNABLE_TO_VERIFY"]);
export type RubricEvalStatus = z.infer<typeof RubricEvalStatusSchema>;

export const SuggestionSeveritySchema = z.enum(["HIGH", "MEDIUM", "LOW"]);
export const SuggestionCategorySchema = z.enum([
  "FUNCTIONALITY",
  "ARCHITECTURE",
  "SECURITY",
  "VALIDATION",
  "ERROR_HANDLING",
  "TESTING",
  "DOCUMENTATION",
  "CI_CD",
]);

export const RubricEvaluationItemSchema = z.object({
  criterionKey: z.string().describe("Matching evaluation rubric criterion key"),
  criterionTitle: z.string().describe("Matching evaluation rubric criterion title"),
  status: RubricEvalStatusSchema,
  rationale: z.string().describe("Concise evidence-backed explanation referencing inspected code"),
  evidencePaths: z.array(z.string()).describe("Repository file paths inspected that support this rating"),
});

export const ImprovementSuggestionSchema = z.object({
  severity: SuggestionSeveritySchema,
  category: SuggestionCategorySchema,
  title: z.string().describe("Short actionable heading"),
  detail: z.string().describe("Specific issue observed and concrete improvement suggestion"),
  filePath: z.string().nullable().describe("Exact repository file path if applicable, or null"),
});

export const PreviousFeedbackStatusSchema = z.enum([
  "NOT_APPLICABLE",
  "ADDRESSED",
  "PARTIALLY_ADDRESSED",
  "NOT_ADDRESSED",
]);

export const AiCodeReviewLlmOutputSchema = z.object({
  verdict: AiReviewVerdictSchema.describe(
    "LOOKS_CLEAR when core requirements and required rubric items appear satisfied; NEEDS_ATTENTION when improvements or fixes are needed; INCOMPLETE when major deliverables are missing.",
  ),
  summary: z.string().describe("Concise 2-4 sentence technical overview for the admin reviewer."),
  rubricEvaluations: z.array(RubricEvaluationItemSchema),
  strengths: z.array(z.string()).describe("Notable technical strengths verified in the code."),
  improvementSuggestions: z.array(ImprovementSuggestionSchema),
  securityAndQualityFlags: z
    .array(z.string())
    .describe("Potential security risks, committed secrets, missing validation, or error-handling gaps."),
  previousFeedbackStatus: PreviousFeedbackStatusSchema,
  previousFeedbackSummary: z
    .string()
    .nullable()
    .describe("If this is a resubmission with prior reviewer feedback, summarize whether it was resolved; otherwise null."),
});

export type AiCodeReviewLlmOutput = z.infer<typeof AiCodeReviewLlmOutputSchema>;

export const BatchSummaryLlmOutputSchema = z.object({
  moduleHighlights: z
    .array(z.string())
    .describe("Concise summary of implemented routes, components, schemas, validation, auth, and tests found in these files."),
  potentialIssues: z.array(ImprovementSuggestionSchema),
  securityAndQualityFlags: z.array(z.string()),
});

export type BatchSummaryLlmOutput = z.infer<typeof BatchSummaryLlmOutputSchema>;

export interface ProjectReviewSpec {
  id: string;
  title: string;
  stage: string;
  description: string;
  problemStatement: string;
  learningObjectives: string[];
  functionalRequirements: string[];
  technicalRequirements: string[];
  constraints: string[];
  expectedDeliverables: string[];
  evaluationRubric: RubricCriterion[];
  requiresAutomatedTests: boolean;
  requiresGitHubActionsEvidence: boolean;
}

export interface ReviewGraphInput {
  submissionId: string;
  version: number;
  repoOwner: string;
  repoName: string;
  branchName: string;
  commitSha: string;
  liveUrl: string | null;
  studentNotes: string | null;
  previousDecisionNote: string | null;
  authenticitySummary?: {
    riskLevel: string;
    riskScore: number;
    flags: Array<{ code: string; severity: string; title: string; detail: string }>;
  } | null;
  projectSpec: ProjectReviewSpec;
}

export interface InspectedFileMeta {
  path: string;
  charsRead: number;
  originalLength: number;
  truncated: boolean;
}

export interface AiCodeReviewReport extends AiCodeReviewLlmOutput {
  metadata: {
    commitSha: string;
    branchName: string;
    model: string;
    promptVersion: string;
    analysisMode: "SINGLE_PASS" | "MAP_REDUCE" | "EMPTY_REPO";
    totalRepoFiles: number;
    reviewableFilesCount: number;
    inspectedFiles: InspectedFileMeta[];
    treeTruncated: boolean;
    ciEvidence: GitHubActionsEvidenceResult | null;
    requiredChecks: {
      automatedTests: boolean;
      gitHubActionsCi: boolean;
    };
    warnings: string[];
    generatedAt: string;
  };
}

export interface AiCodeReviewConfig {
  apiKey: string;
  model: string;
  timeoutMs: number;
  singlePassMaxChars: number;
  maxTotalChars: number;
  maxFiles: number;
  maxSingleFileChars: number;
}

const parsePositiveInt = (raw: string | undefined, fallback: number, min: number) => {
  if (!raw?.trim()) return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.trunc(parsed);
};

export const getAiCodeReviewConfig = (): AiCodeReviewConfig => {
  const apiKey = process.env.GROQ_API_KEY?.trim() ?? "";
  const model =
    process.env.GROQ_CODE_REVIEW_MODEL?.trim()
    || process.env.GROQ_GENERATION_MODEL?.trim()
    || "openai/gpt-oss-120b";
  const timeoutMs = parsePositiveInt(process.env.GROQ_REQUEST_TIMEOUT_MS, 60_000, 5_000);
  const singlePassMaxChars = parsePositiveInt(process.env.AI_REVIEW_SINGLE_PASS_CHARS, 75_000, 10_000);
  const maxTotalChars = Math.max(
    singlePassMaxChars,
    parsePositiveInt(process.env.AI_REVIEW_MAX_TOTAL_CHARS, 180_000, 20_000),
  );
  const maxFiles = parsePositiveInt(process.env.AI_REVIEW_MAX_FILES, 28, 5);
  const maxSingleFileChars = parsePositiveInt(process.env.AI_REVIEW_MAX_SINGLE_FILE_CHARS, 12_000, 2_000);

  return {
    apiKey,
    model,
    timeoutMs,
    singlePassMaxChars,
    maxTotalChars,
    maxFiles,
    maxSingleFileChars,
  };
};
