import { randomInt } from "crypto";
import type {
  AssessmentDifficultyName,
  AssessmentQuestion,
  SafeAssessmentQuestion,
} from "../types/assessment";
import { stageRules } from "./questionBankService";

export class AssessmentSelectionError extends Error {
  constructor(message: string, public readonly details: unknown = {}) {
    super(message);
    this.name = "AssessmentSelectionError";
  }
}

export const difficultySequence: AssessmentDifficultyName[] = ["EASY", "MEDIUM", "ADVANCED"];

export const shuffled = <T>(values: T[]): T[] => {
  const copy = [...values];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const target = randomInt(index + 1);
    [copy[index], copy[target]] = [copy[target] as T, copy[index] as T];
  }
  return copy;
};

export const buildTechnologyDistribution = (
  technologies: string[],
  totalQuestions: number,
  attemptNumber: number,
) => {
  if (!technologies.length) throw new AssessmentSelectionError("The node has no technologies.");
  const baseQuestions = Math.floor(totalQuestions / technologies.length);
  const remainder = totalQuestions % technologies.length;
  const rotationStep = remainder || 1;
  const rotationStart = (((attemptNumber - 1) * rotationStep) % technologies.length + technologies.length) % technologies.length;
  return Object.fromEntries(technologies.map((technology, index) => {
    const rotatedPosition = (index - rotationStart + technologies.length) % technologies.length;
    return [technology, baseQuestions + (rotatedPosition < remainder ? 1 : 0)];
  })) as Record<string, number>;
};

export const selectStageQuestions = (
  bank: AssessmentQuestion[],
  difficulty: AssessmentDifficultyName,
  technologies: string[],
  attemptNumber: number,
  previouslyAssignedIds: Set<string>,
) => {
  const totalQuestions = stageRules[difficulty].totalQuestions;
  const baseQuestions = Math.floor(totalQuestions / technologies.length);
  const remainder = totalQuestions % technologies.length;
  const rotationStart = (((attemptNumber - 1) * (remainder || 1)) % technologies.length + technologies.length) % technologies.length;
  const preferredOrder = [...technologies.slice(rotationStart), ...technologies.slice(0, rotationStart)];
  const eligibleByTechnology = new Map(technologies.map((technology) => [technology, bank.filter((question) =>
    question.difficulty === difficulty
    && question.primaryTechnology === technology
    && question.adminReview?.status === "APPROVED"
    && question.aiValidation?.status === "PASSED",
  )]));
  const extraTechnologies = [...technologies]
    .sort((left, right) => {
      const leftUnseen = (eligibleByTechnology.get(left) ?? []).filter((question) => !previouslyAssignedIds.has(question.id)).length;
      const rightUnseen = (eligibleByTechnology.get(right) ?? []).filter((question) => !previouslyAssignedIds.has(question.id)).length;
      return rightUnseen - leftUnseen || preferredOrder.indexOf(left) - preferredOrder.indexOf(right);
    })
    .slice(0, remainder);
  const distribution = Object.fromEntries(technologies.map((technology) => [
    technology,
    baseQuestions + (extraTechnologies.includes(technology) ? 1 : 0),
  ])) as Record<string, number>;
  const selected: AssessmentQuestion[] = [];
  for (const technology of technologies) {
    const required = distribution[technology] ?? 0;
    const eligible = eligibleByTechnology.get(technology) ?? [];
    if (eligible.length < required) {
      throw new AssessmentSelectionError("The published bank cannot satisfy the technology distribution.", {
        difficulty,
        technology,
        required,
        available: eligible.length,
      });
    }
    const unseen = shuffled(eligible.filter((question) => !previouslyAssignedIds.has(question.id)));
    const seen = shuffled(eligible.filter((question) => previouslyAssignedIds.has(question.id)));
    selected.push(...unseen.slice(0, required));
    if (unseen.length < required) selected.push(...seen.slice(0, required - unseen.length));
  }

  return shuffled(selected.map((question) => ({
    ...question,
    relatedTechnologies: [...question.relatedTechnologies],
    options: shuffled(question.options.map((option) => ({ ...option }))),
    evidence: question.evidence.map((reference) => ({ ...reference })),
    aiValidation: { ...question.aiValidation, issues: [...question.aiValidation.issues] },
    adminReview: { ...question.adminReview },
  })));
};

export const safeQuestionSet = (questions: AssessmentQuestion[]): SafeAssessmentQuestion[] =>
  questions.map((question) => ({
    id: question.id,
    type: question.type,
    prompt: question.prompt,
    ...(question.codeSnippet ? { codeSnippet: question.codeSnippet } : {}),
    options: question.options.map((option) => ({ id: option.id, text: option.text })),
  }));

export const nextDifficultyFromPassed = (passed: Set<string>): AssessmentDifficultyName | null =>
  difficultySequence.find((difficulty) => !passed.has(difficulty)) ?? null;
