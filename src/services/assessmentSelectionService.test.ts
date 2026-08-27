import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTechnologyDistribution,
  nextDifficultyFromPassed,
  safeQuestionSet,
  selectStageQuestions,
} from "./assessmentSelectionService";
import { didPassStage, validateQuestionBankForPublication } from "./questionBankService";
import type { AssessmentDifficultyName, AssessmentQuestion, TranscriptSection } from "../types/assessment";
import { normalizeTechnologyNames } from "./learningNodeService";
import { generationQuotasFor, selectGenerationSections } from "./assessmentGenerationService";

const technologies = ["Node.js", "Express", "PostgreSQL"];
const section: TranscriptSection = { id: "section-1", sequence: 1, startMs: 0, endMs: 60_000, text: "Grounded source" };
const question = (difficulty: AssessmentDifficultyName, technology: string, index: number): AssessmentQuestion => ({
  id: `${difficulty}-${technology}-${index}`,
  primaryTechnology: technology,
  relatedTechnologies: [],
  difficulty,
  type: "CONCEPTUAL_MCQ",
  prompt: `Question ${index}`,
  options: [{ id: `right-${index}`, text: "Right" }, { id: `wrong-${index}`, text: "Wrong" }],
  correctOptionId: `right-${index}`,
  explanation: "Because the source says so.",
  evidence: [{ sectionId: section.id, startMs: 0, endMs: 60_000 }],
  aiValidation: { status: "PASSED", grounded: true, answerCorrect: true, difficultyAppropriate: true, technologyAppropriate: true, unambiguous: true, issues: [] },
  adminReview: { status: "APPROVED", editedAt: "2026-08-24T10:00:00.000Z", reviewedById: "admin-1" },
});

const fullBank = () => ([
  ...technologies.flatMap((technology) => Array.from({ length: 10 }, (_, index) => question("EASY", technology, index))),
  ...technologies.flatMap((technology) => Array.from({ length: 8 }, (_, index) => question("MEDIUM", technology, index))),
  ...technologies.flatMap((technology) => Array.from({ length: 5 }, (_, index) => question("ADVANCED", technology, index))),
]);

test("legacy comma-delimited technology entries normalize into distinct array values", () => {
  assert.deepEqual(normalizeTechnologyNames(["HTML, CSS, JS", "CSS"]), ["HTML", "CSS", "JS"]);
  assert.deepEqual(normalizeTechnologyNames(["React + TS", "Git/GitHub"]), ["React + TS", "Git/GitHub"]);
});

test("generation retries request twice the remaining per-technology quota", () => {
  assert.deepEqual(generationQuotasFor({ HTML: 4, CSS: 3, JS: 0 }, false), { HTML: 4, CSS: 3, JS: 0 });
  assert.deepEqual(generationQuotasFor({ HTML: 4, CSS: 3, JS: 0 }, true), { HTML: 8, CSS: 6, JS: 0 });
});

test("each difficulty receives a different transcript-section partition", () => {
  const sections = Array.from({ length: 9 }, (_, index) => ({
    id: `section-${index}`, sequence: index, startMs: index * 1000, endMs: (index + 1) * 1000, text: `Topic ${index}`,
  }));
  const easy = selectGenerationSections(sections, 180_000, 0, 3).map((item) => item.id);
  const medium = selectGenerationSections(sections, 180_000, 1, 3).map((item) => item.id);
  const advanced = selectGenerationSections(sections, 180_000, 2, 3).map((item) => item.id);
  assert.equal(easy.some((id) => medium.includes(id) || advanced.includes(id)), false);
  assert.equal(medium.some((id) => advanced.includes(id)), false);
  assert.equal(new Set([...easy, ...medium, ...advanced]).size, sections.length);
});

test("technology distributions are near-equal and rotate remainders across retries", () => {
  assert.deepEqual(Object.values(buildTechnologyDistribution(technologies, 10, 1)).sort(), [3, 3, 4]);
  assert.deepEqual(Object.values(buildTechnologyDistribution(technologies, 8, 1)).sort(), [2, 3, 3]);
  assert.deepEqual(Object.values(buildTechnologyDistribution(technologies, 5, 1)).sort(), [1, 2, 2]);
  assert.equal(buildTechnologyDistribution(technologies, 10, 1)["Node.js"], 4);
  assert.equal(buildTechnologyDistribution(technologies, 10, 2)["Express"], 4);
  assert.equal(buildTechnologyDistribution(technologies, 10, 3)["PostgreSQL"], 4);
  const fiveTechnologies = ["A", "B", "C", "D", "E"];
  const aggregate = Object.fromEntries(fiveTechnologies.map((tech) => [tech, 0]));
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const distribution = buildTechnologyDistribution(fiveTechnologies, 8, attempt);
    for (const tech of fiveTechnologies) aggregate[tech] = (aggregate[tech] ?? 0) + (distribution[tech] ?? 0);
  }
  assert.deepEqual(Object.values(aggregate).sort(), [4, 5, 5, 5, 5]);
});

test("published bank quotas accept three balanced sets", () => {
  const result = validateQuestionBankForPublication(fullBank(), technologies, [section]);
  assert.equal(result.valid, true, result.issues.join("\n"));
  assert.equal(result.counts.EASY["Express"], 10);
});

test("selection avoids seen questions and safe output strips private fields", () => {
  const bank = fullBank();
  const firstEasy = new Set(bank.filter((candidate) => candidate.difficulty === "EASY").slice(0, 3).map((candidate) => candidate.id));
  const selected = selectStageQuestions(bank, "EASY", technologies, 1, firstEasy);
  assert.equal(selected.length, 10);
  assert.equal(selected.some((candidate) => firstEasy.has(candidate.id)), false);
  const safe = safeQuestionSet(selected) as unknown as Array<Record<string, unknown>>;
  for (const item of safe) {
    assert.equal("correctOptionId" in item, false);
    assert.equal("explanation" in item, false);
    assert.equal("evidence" in item, false);
    assert.equal("primaryTechnology" in item, false);
    assert.equal("aiValidation" in item, false);
  }
});

test("selection follows uneven publishable availability before repeating questions", () => {
  const twoTechnologies = ["A", "B"];
  const bank = [
    ...Array.from({ length: 15 }, (_, index) => question("ADVANCED", "A", index)),
    ...Array.from({ length: 15 }, (_, index) => question("ADVANCED", "B", index)),
  ];
  const seen = new Set<string>();
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const selected = selectStageQuestions(bank, "ADVANCED", twoTechnologies, attempt, seen);
    assert.equal(selected.some((candidate) => seen.has(candidate.id)), false);
    selected.forEach((candidate) => seen.add(candidate.id));
  }
  assert.equal(seen.size, 30);
});

test("score boundaries enforce 80 percent for easy and 70 percent for medium and advanced", () => {
  assert.equal(didPassStage("EASY", 7), false);
  assert.equal(didPassStage("EASY", 8), true);
  assert.equal(didPassStage("MEDIUM", 6), false);
  assert.equal(didPassStage("MEDIUM", 7), true);
  assert.equal(didPassStage("ADVANCED", 6), false);
  assert.equal(didPassStage("ADVANCED", 7), true);
});

test("assessment resumes at the first level not yet passed", () => {
  assert.equal(nextDifficultyFromPassed(new Set()), "EASY");
  assert.equal(nextDifficultyFromPassed(new Set(["EASY"])), "MEDIUM");
  assert.equal(nextDifficultyFromPassed(new Set(["EASY", "MEDIUM"])), "ADVANCED");
  assert.equal(nextDifficultyFromPassed(new Set(["EASY", "MEDIUM", "ADVANCED"])), null);
});
