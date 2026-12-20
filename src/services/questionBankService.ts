import type {
  AssessmentDifficultyName,
  AssessmentQuestion,
  TranscriptSection,
} from "../types/assessment";

const difficulties = new Set<AssessmentDifficultyName>(["EASY", "MEDIUM", "ADVANCED"]);
const questionTypes = new Set(["CONCEPTUAL_MCQ", "CODE_OUTPUT_MCQ", "DEBUGGING_MCQ"]);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const nonEmpty = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim());

export interface BankValidationResult {
  valid: boolean;
  issues: string[];
  counts: Record<AssessmentDifficultyName, Record<string, number>>;
}

export const asQuestionBank = (value: unknown): AssessmentQuestion[] =>
  Array.isArray(value) ? value as unknown as AssessmentQuestion[] : [];

export const asTranscriptSections = (value: unknown): TranscriptSection[] =>
  Array.isArray(value) ? value as unknown as TranscriptSection[] : [];

export const validateQuestionStructure = (
  value: unknown,
  technologies: string[],
  sections: TranscriptSection[],
  requirePublicationState = false,
): string[] => {
  if (!isRecord(value)) return ["Question must be an object."];
  const id = nonEmpty(value.id) ? value.id : "unknown";
  const prefix = `Question ${id}`;
  const issues: string[] = [];
  if (!nonEmpty(value.id)) issues.push(`${prefix} requires a stable ID.`);
  if (!technologies.includes(String(value.primaryTechnology ?? ""))) issues.push(`${prefix} has an unknown primary technology.`);
  if (!difficulties.has(value.difficulty as AssessmentDifficultyName)) issues.push(`${prefix} has an invalid difficulty.`);
  if (!questionTypes.has(String(value.type))) issues.push(`${prefix} has an invalid question type.`);
  if (!nonEmpty(value.prompt)) issues.push(`${prefix} requires a prompt.`);
  if (!nonEmpty(value.explanation)) issues.push(`${prefix} requires a private explanation.`);

  const related = Array.isArray(value.relatedTechnologies) ? value.relatedTechnologies : [];
  if (related.some((technology) => !technologies.includes(String(technology)))) {
    issues.push(`${prefix} references an unknown related technology.`);
  }
  const options = Array.isArray(value.options) ? value.options : [];
  if (options.length < 2 || options.some((option) => !isRecord(option) || !nonEmpty(option.id) || !nonEmpty(option.text))) {
    issues.push(`${prefix} requires at least two valid answer options.`);
  }
  const normalizedOptionTexts = options
    .filter(isRecord)
    .map((option) => (typeof option.text === "string" ? option.text.trim().toLowerCase().replace(/\s+/g, " ") : ""));
  if (new Set(normalizedOptionTexts).size !== normalizedOptionTexts.length) {
    issues.push(`${prefix} has duplicate answer option text.`);
  }
  const optionIds = options.filter(isRecord).map((option) => String(option.id ?? ""));
  if (new Set(optionIds).size !== optionIds.length) issues.push(`${prefix} has duplicate option IDs.`);
  if (!optionIds.includes(String(value.correctOptionId ?? ""))) issues.push(`${prefix} has an invalid correct option.`);

  const sectionById = new Map(sections.map((section) => [section.id, section]));
  const evidence = Array.isArray(value.evidence) ? value.evidence : [];
  if (!evidence.length) issues.push(`${prefix} requires transcript evidence.`);
  for (const reference of evidence) {
    if (!isRecord(reference) || !nonEmpty(reference.sectionId)) {
      issues.push(`${prefix} has malformed transcript evidence.`);
      continue;
    }
    const section = sectionById.get(reference.sectionId);
    if (!section) {
      issues.push(`${prefix} references an unknown transcript section.`);
      continue;
    }
    if (typeof reference.startMs !== "number" || typeof reference.endMs !== "number"
      || reference.startMs < section.startMs || reference.endMs > section.endMs || reference.endMs <= reference.startMs) {
      issues.push(`${prefix} has evidence timestamps outside its transcript section.`);
    }
  }

  if (requirePublicationState) {
    const validation = isRecord(value.aiValidation) ? value.aiValidation : null;
    if (!validation || validation.status !== "PASSED"
      || validation.grounded !== true || validation.answerCorrect !== true
      || validation.difficultyAppropriate !== true || validation.technologyAppropriate !== true
      || validation.unambiguous !== true) {
      issues.push(`${prefix} has not passed separate AI validation.`);
    }
    const review = isRecord(value.adminReview) ? value.adminReview : null;
    if (!review || review.status !== "APPROVED" || !nonEmpty(review.editedAt) || !nonEmpty(review.reviewedById)) {
      issues.push(`${prefix} has not been edited/reviewed and approved by an administrator.`);
    }
  }
  return issues;
};

const minimums: Record<AssessmentDifficultyName, number> = { EASY: 10, MEDIUM: 10, ADVANCED: 10 };

export const validateQuestionBankForPublication = (
  value: unknown,
  technologies: string[],
  sections: TranscriptSection[],
): BankValidationResult => {
  const questions = asQuestionBank(value);
  const approvedQuestions = questions.filter((question) => question.adminReview?.status === "APPROVED");
  const issues = approvedQuestions.flatMap((question) => validateQuestionStructure(question, technologies, sections, true));
  const ids = questions.map((question) => question.id);
  if (new Set(ids).size !== ids.length) issues.push("Question IDs must be unique within the bank.");
  const counts = Object.fromEntries(
    [...difficulties].map((difficulty) => [difficulty, Object.fromEntries(technologies.map((technology) => [technology, 0]))]),
  ) as Record<AssessmentDifficultyName, Record<string, number>>;

  for (const question of questions) {
    if (question.adminReview?.status === "APPROVED"
      && difficulties.has(question.difficulty)
      && technologies.includes(question.primaryTechnology)) {
      counts[question.difficulty][question.primaryTechnology] = (counts[question.difficulty][question.primaryTechnology] ?? 0) + 1;
    }
  }
  for (const difficulty of difficulties) {
    const technologyCounts = technologies.map((technology) => counts[difficulty][technology] ?? 0);
    const total = technologyCounts.reduce((sum, count) => sum + count, 0);
    if (total < minimums[difficulty]) {
      issues.push(`${difficulty} requires at least ${minimums[difficulty]} approved questions; found ${total}.`);
    }
    if (technologyCounts.length && Math.max(...technologyCounts) - Math.min(...technologyCounts) > 1) {
      issues.push(`${difficulty} approved questions are not balanced across node technologies.`);
    }
  }
  return { valid: issues.length === 0, issues: [...new Set(issues)], counts };
};

export const stageRules: Record<AssessmentDifficultyName, { totalQuestions: number; requiredCorrect: number }> = {
  EASY: { totalQuestions: 5, requiredCorrect: 4 },
  MEDIUM: { totalQuestions: 5, requiredCorrect: 4 },
  ADVANCED: { totalQuestions: 5, requiredCorrect: 4 },
};

export const didPassStage = (difficulty: AssessmentDifficultyName, correctCount: number) =>
  correctCount >= stageRules[difficulty].requiredCorrect;
