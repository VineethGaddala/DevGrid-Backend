import { createHash, randomUUID } from "crypto";
import { Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/prisma";
import type { AssessmentDifficultyName, AssessmentQuestion, TranscriptSection } from "../types/assessment";
import { findLearningNode, findLearningResource, normalizeTechnologyNames } from "./learningNodeService";
import { asQuestionBank, asTranscriptSections, validateQuestionStructure } from "./questionBankService";
import { generateQuestionCandidates, getGroqAssessmentConfig, GroqRequestError, validateQuestionCandidates } from "./groqAssessmentService";

const targets: Record<AssessmentDifficultyName, number> = { EASY: 10, MEDIUM: 10, ADVANCED: 10 };
const difficulties: AssessmentDifficultyName[] = ["EASY", "MEDIUM", "ADVANCED"];
const inputJson = (value: unknown) => value as Prisma.InputJsonValue;
export const ASSESSMENT_PROMPT_VERSION = "assessment-bank-v4-diverse-mcq";

export interface AssessmentGenerationProgress {
  required: number;
  accepted: number;
  remaining: number;
  byDifficulty: Record<AssessmentDifficultyName, { required: number; accepted: number; remaining: number }>;
}

const quotaFor = (difficulty: AssessmentDifficultyName, technologyIndex: number, technologyCount: number) =>
  Math.floor(targets[difficulty] / technologyCount) + (technologyIndex < targets[difficulty] % technologyCount ? 1 : 0);

export const getAssessmentGenerationProgress = (value: unknown, technologies: string[]): AssessmentGenerationProgress => {
  const eligible = asQuestionBank(value).filter((question) => question.aiValidation?.status === "PASSED" && question.adminReview?.status !== "REJECTED");
  const byDifficulty = Object.fromEntries(difficulties.map((difficulty) => {
    const accepted = technologies.reduce((sum, technology, technologyIndex) => {
      const count = eligible.filter((question) => question.difficulty === difficulty && question.primaryTechnology === technology).length;
      return sum + Math.min(count, quotaFor(difficulty, technologyIndex, technologies.length));
    }, 0);
    return [difficulty, { required: targets[difficulty], accepted, remaining: Math.max(0, targets[difficulty] - accepted) }];
  })) as AssessmentGenerationProgress["byDifficulty"];
  const required = Object.values(targets).reduce((sum, count) => sum + count, 0);
  const accepted = difficulties.reduce((sum, difficulty) => sum + byDifficulty[difficulty].accepted, 0);
  return { required, accepted, remaining: required - accepted, byDifficulty };
};

const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
export const questionFingerprint = (prompt: string, options: Array<{ text: string }>) =>
  createHash("sha256").update(JSON.stringify([normalize(prompt), ...options.map((option) => normalize(option.text)).sort()])).digest("hex");

export const selectGenerationSections = (
  sections: TranscriptSection[],
  characterBudget = 180_000,
  bucketIndex = 0,
  bucketCount = 1,
) => {
  const bucket = sections.filter((_section, index) => index % bucketCount === bucketIndex);
  const available = bucket.length ? bucket : sections;
  const totalLength = available.reduce((sum, section) => sum + section.text.length, 0);
  if (totalLength <= characterBudget) return available;
  const targetCount = Math.max(1, Math.floor(available.length * characterBudget / totalLength));
  const selected: TranscriptSection[] = [];
  let length = 0;
  for (let position = 0; position < targetCount; position += 1) {
    const index = Math.min(available.length - 1, Math.floor(position * available.length / targetCount));
    const section = available[index];
    if (!section || (selected.length && length + section.text.length > characterBudget)) continue;
    selected.push(section);
    length += section.text.length;
  }
  return selected;
};

const remainingQuotas = (bank: AssessmentQuestion[], technologies: string[], difficulty: AssessmentDifficultyName) =>
  Object.fromEntries(technologies.map((technology, technologyIndex) => {
    const accepted = bank.filter((question) => question.difficulty === difficulty && question.primaryTechnology === technology
      && question.aiValidation?.status === "PASSED" && question.adminReview?.status !== "REJECTED").length;
    return [technology, Math.max(0, quotaFor(difficulty, technologyIndex, technologies.length) - accepted)];
  }));

export const generationQuotasFor = (remaining: Record<string, number>, retrying: boolean) =>
  Object.fromEntries(Object.entries(remaining).map(([technology, count]) => [technology, retrying ? count * 2 : count]));

const remainingQuestionTypeQuotas = (bank: AssessmentQuestion[], difficulty: AssessmentDifficultyName, remainingCount: number) => {
  const eligible = bank.filter((question) => question.difficulty === difficulty
    && question.aiValidation?.status === "PASSED" && question.adminReview?.status !== "REJECTED");
  const debugging = eligible.filter((question) => question.type === "DEBUGGING_MCQ").length;
  const debuggingNeeded = Math.min(remainingCount, Math.max(0, 3 - debugging));
  return {
    CONCEPTUAL_MCQ: remainingCount - debuggingNeeded,
    DEBUGGING_MCQ: debuggingNeeded,
  };
};

export const processAssessmentGeneration = async (payload: Record<string, unknown>) => {
  const assessmentId = typeof payload.assessmentId === "string" ? payload.assessmentId : "";
  const expectedHash = typeof payload.transcriptHash === "string" ? payload.transcriptHash : "";
  const requestedAsRetry = payload.isRetry === true;
  const assessment = await prisma.resourceAssessment.findUnique({
    where: { id: assessmentId }, include: { path: { select: { technologiesJson: true } } },
  });
  if (!assessment) return;
  if (assessment.transcriptHash !== expectedHash || !["GENERATION_QUEUED", "GENERATING"].includes(assessment.status)) return;
  const node = findLearningNode(assessment.path.technologiesJson, assessment.nodeId);
  const resource = node ? findLearningResource(node, assessment.resourceId) : null;
  if (!node || resource?.type !== "VIDEO" || resource.url !== assessment.resourceUrlSnapshot) {
    await prisma.resourceAssessment.update({ where: { id: assessment.id }, data: { status: "FAILED", generationError: "Assessment source changed before generation started." } });
    return;
  }

  const sections = asTranscriptSections(assessment.transcriptSectionsJson);
  const technologies = normalizeTechnologyNames(assessment.nodeTechnologies);
  if (!sections.length || !technologies.length) {
    await prisma.resourceAssessment.update({ where: { id: assessment.id }, data: { status: "FAILED", generationError: "Transcript sections and node technologies are required." } });
    return;
  }
  await prisma.resourceAssessment.update({ where: { id: assessment.id }, data: { status: "GENERATING", generationError: null } });
  const config = getGroqAssessmentConfig();

  try {
    for (const [difficultyIndex, difficulty] of difficulties.entries()) {
      const latest = await prisma.resourceAssessment.findUnique({ where: { id: assessment.id }, select: { status: true, transcriptHash: true, questionBankJson: true } });
      if (!latest || latest.transcriptHash !== expectedHash || latest.status !== "GENERATING") return;
      const bank = asQuestionBank(latest.questionBankJson);
      const quotas = remainingQuotas(bank, technologies, difficulty);
      const remainingCount = Object.values(quotas).reduce((sum, count) => sum + count, 0);
      if (!remainingCount) continue;
      const alreadyAcceptedForDifficulty = targets[difficulty] - remainingCount;
      const retryingDifficulty = requestedAsRetry || alreadyAcceptedForDifficulty > 0;
      const generationQuotas = generationQuotasFor(quotas, retryingDifficulty);
      const questionTypeQuotas = remainingQuestionTypeQuotas(bank, difficulty, remainingCount);
      const generationQuestionTypeQuotas = generationQuotasFor(questionTypeQuotas, retryingDifficulty) as Record<"CONCEPTUAL_MCQ" | "DEBUGGING_MCQ", number>;
      const requestedCount = Object.values(generationQuotas).reduce((sum, count) => sum + count, 0);
      const sourceSections = selectGenerationSections(sections, 180_000, difficultyIndex, difficulties.length);
      const sectionById = new Map(sourceSections.map((section) => [section.id, section]));
      await prisma.resourceAssessment.update({ where: { id: assessment.id }, data: { generationError: `Generating ${requestedCount} ${difficulty.toLowerCase()} candidates for ${remainingCount} remaining bank slots with ${config.generatorModel}.` } });
      const candidates = await generateQuestionCandidates({
        technologies,
        technologyQuotas: generationQuotas,
        questionTypeQuotas: generationQuestionTypeQuotas,
        difficulty,
        count: requestedCount,
        sections: sourceSections,
        excludedQuestions: bank.map((question) => ({ difficulty: question.difficulty, primaryTechnology: question.primaryTechnology, prompt: question.prompt })),
      });
      let acceptedThisBatch = 0;
      const rejectionReasons = new Set<string>();
      const preparedCandidates: Array<{
        candidateId: string;
        candidate: typeof candidates[number];
        evidenceSections: TranscriptSection[];
        fingerprint: string;
      }> = [];

      for (const candidate of candidates) {
        if (!technologies.includes(candidate.primaryTechnology) || candidate.difficulty !== difficulty
          || (generationQuotas[candidate.primaryTechnology] ?? 0) <= 0
          || !(candidate.type in generationQuestionTypeQuotas)
          || (generationQuestionTypeQuotas[candidate.type as "CONCEPTUAL_MCQ" | "DEBUGGING_MCQ"] ?? 0) <= 0
          || !Array.isArray(candidate.options) || candidate.options.length !== 4 || candidate.options.some((option) => typeof option?.text !== "string" || !option.text.trim())
          || !Number.isInteger(candidate.correctOptionIndex) || !candidate.options[candidate.correctOptionIndex]
          || !Array.isArray(candidate.evidenceSectionIds) || !candidate.evidenceSectionIds.length) {
          rejectionReasons.add("generator output failed local structure or target checks");
          continue;
        }
        const evidenceSections = candidate.evidenceSectionIds.map((id) => sectionById.get(id)).filter((section): section is TranscriptSection => Boolean(section));
        if (evidenceSections.length !== new Set(candidate.evidenceSectionIds).size) {
          rejectionReasons.add("candidate referenced evidence outside the supplied transcript sections");
          continue;
        }
        const fingerprint = questionFingerprint(candidate.prompt, candidate.options);
        if (bank.some((question) => questionFingerprint(question.prompt, question.options) === fingerprint)) {
          rejectionReasons.add("candidate duplicated an existing question");
          continue;
        }
        preparedCandidates.push({ candidateId: randomUUID(), candidate, evidenceSections, fingerprint });
      }

      await prisma.resourceAssessment.update({ where: { id: assessment.id }, data: { generationError: `Validating the ${difficulty.toLowerCase()} batch (${preparedCandidates.length} questions) with ${config.validatorModel}.` } });
      const validationResults = preparedCandidates.length
        ? await validateQuestionCandidates({
            difficulty,
            candidates: preparedCandidates.map(({ candidateId, candidate }) => ({ candidateId, candidate })),
            evidenceSections: [...new Map(preparedCandidates.flatMap(({ evidenceSections }) => evidenceSections).map((section) => [section.id, section])).values()],
          })
        : [];
      const validationByCandidateId = new Map(validationResults.map((validation) => [validation.candidateId, validation]));

      for (const { candidateId, candidate, evidenceSections, fingerprint } of preparedCandidates) {
        if ((quotas[candidate.primaryTechnology] ?? 0) <= 0) continue;
        const candidateType = candidate.type as "CONCEPTUAL_MCQ" | "DEBUGGING_MCQ";
        if ((questionTypeQuotas[candidateType] ?? 0) <= 0) continue;
        const validation = validationByCandidateId.get(candidateId);
        if (!validation) {
          rejectionReasons.add("batch validator omitted a generated candidate");
          continue;
        }
        const passed = validation.grounded && validation.answerCorrect && validation.difficultyAppropriate
          && validation.technologyAppropriate && validation.unambiguous;
        if (!passed) {
          rejectionReasons.add(validation.issues[0] || "candidate failed independent AI validation");
          continue;
        }
        const options = candidate.options.map((option) => ({ id: randomUUID(), text: option.text.trim() }));
        const question: AssessmentQuestion = {
          id: randomUUID(), primaryTechnology: candidate.primaryTechnology,
          relatedTechnologies: candidate.relatedTechnologies.filter((technology) => technologies.includes(technology)),
          difficulty: candidate.difficulty,
          type: candidate.type,
          prompt: candidate.prompt.trim(),
          codeSnippet: candidate.codeSnippet?.trim() || null,
          options, correctOptionId: options[candidate.correctOptionIndex]!.id, 
          explanation: candidate.explanation.trim(),
          evidence: evidenceSections.map((section) => ({ sectionId: section.id, 
          startMs: section.startMs, endMs: section.endMs })),
          aiValidation: {
            status: "PASSED", grounded: validation.grounded, answerCorrect: validation.answerCorrect,
            difficultyAppropriate: validation.difficultyAppropriate, technologyAppropriate: validation.technologyAppropriate,
            unambiguous: validation.unambiguous, issues: validation.issues,
          }, adminReview: { status: "PENDING" },
          generation: { provider: "groq", generatorModel: config.generatorModel, validatorModel: config.validatorModel, promptVersion: ASSESSMENT_PROMPT_VERSION, generatedAt: new Date().toISOString(), fingerprint },
        };
        if (validateQuestionStructure(question, technologies, sections).length) {
          rejectionReasons.add("candidate failed final question-bank validation");
          continue;
        }
        const current = await prisma.resourceAssessment.findUnique({ where: { id: assessment.id }, select: { status: true, questionBankJson: true } });
        if (!current || current.status !== "GENERATING") return;
        const currentBank = asQuestionBank(current.questionBankJson);
        if (currentBank.some((item) => questionFingerprint(item.prompt, item.options) === fingerprint)) continue;
        await prisma.resourceAssessment.update({ where: { id: assessment.id }, data: { questionBankJson: inputJson([...currentBank, question]) } });
        bank.push(question);
        quotas[candidate.primaryTechnology] = Math.max(0, (quotas[candidate.primaryTechnology] ?? 0) - 1);
        questionTypeQuotas[candidateType] = Math.max(0, (questionTypeQuotas[candidateType] ?? 0) - 1);
        acceptedThisBatch += 1;
      }
      const progress = getAssessmentGenerationProgress(bank, technologies);
      const progressMessage = acceptedThisBatch
        ? `${difficulty} batch complete: ${acceptedThisBatch}/${remainingCount} remaining bank slots filled from ${preparedCandidates.length} validated candidates; ${progress.accepted}/${progress.required} total saved.`
        : `${difficulty} batch produced no accepted questions. ${[...rejectionReasons][0] ?? "Groq returned no candidates."}`;
      await prisma.resourceAssessment.update({ where: { id: assessment.id }, data: { generationError: progressMessage } });
    }
    const latest = await prisma.resourceAssessment.findUnique({ where: { id: assessment.id }, select: { questionBankJson: true } });
    const progress = getAssessmentGenerationProgress(latest?.questionBankJson, technologies);
    await prisma.resourceAssessment.update({
      where: { id: assessment.id },
      data: progress.remaining
        ? { status: "FAILED", generationError: `The three difficulty batches finished with ${progress.accepted}/${progress.required} validated questions. Retry generation to fill the remaining ${progress.remaining}.` }
        : { status: "REVIEW_REQUIRED", generationError: null },
    });
  } catch (error) {
    if (error instanceof GroqRequestError && error.retryable) throw error;
    const message = error instanceof Error ? error.message : "Unknown generation error";
    await prisma.resourceAssessment.update({ where: { id: assessment.id }, data: { status: "FAILED", generationError: message.slice(0, 2000) } });
  }
};

