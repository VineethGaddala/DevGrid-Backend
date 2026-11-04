import { expect, it } from "vitest";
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

it("legacy comma-delimited technology entries normalize into distinct array values", () => {
  expect(normalizeTechnologyNames(["HTML, CSS, JS", "CSS"])).toEqual(["HTML", "CSS", "JS"]);
  expect(normalizeTechnologyNames(["React + TS", "Git/GitHub"])).toEqual(["React + TS", "Git/GitHub"]);
});

it("generation retries request twice the remaining per-technology quota", () => {
  expect(generationQuotasFor({ HTML: 4, CSS: 3, JS: 0 }, false)).toEqual({ HTML: 4, CSS: 3, JS: 0 });
  expect(generationQuotasFor({ HTML: 4, CSS: 3, JS: 0 }, true)).toEqual({ HTML: 8, CSS: 6, JS: 0 });
});

it("each difficulty receives a different transcript-section partition", () => {
  const sections = Array.from({ length: 9 }, (_, index) => ({
    id: `section-${index}`, sequence: index, startMs: index * 1000, endMs: (index + 1) * 1000, text: `Topic ${index}`,
  }));
  const easy = selectGenerationSections(sections, 180_000, 0, 3).map((item) => item.id);
  const medium = selectGenerationSections(sections, 180_000, 1, 3).map((item) => item.id);
  const advanced = selectGenerationSections(sections, 180_000, 2, 3).map((item) => item.id);
  expect(easy.some((id) => medium.includes(id) || advanced.includes(id))).toBe(false);
  expect(medium.some((id) => advanced.includes(id))).toBe(false);
  expect(new Set([...easy, ...medium, ...advanced]).size).toBe(sections.length);
});

it("technology distributions are near-equal and rotate remainders across retries", () => {
  expect(Object.values(buildTechnologyDistribution(technologies, 10, 1)).sort()).toEqual([3, 3, 4]);
  expect(Object.values(buildTechnologyDistribution(technologies, 8, 1)).sort()).toEqual([2, 3, 3]);
  expect(Object.values(buildTechnologyDistribution(technologies, 5, 1)).sort()).toEqual([1, 2, 2]);
  expect(buildTechnologyDistribution(technologies, 10, 1)["Node.js"]).toBe(4);
  expect(buildTechnologyDistribution(technologies, 10, 2)["Express"]).toBe(4);
  expect(buildTechnologyDistribution(technologies, 10, 3)["PostgreSQL"]).toBe(4);
  const fiveTechnologies = ["A", "B", "C", "D", "E"];
  const aggregate = Object.fromEntries(fiveTechnologies.map((tech) => [tech, 0]));
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const distribution = buildTechnologyDistribution(fiveTechnologies, 8, attempt);
    for (const tech of fiveTechnologies) aggregate[tech] = (aggregate[tech] ?? 0) + (distribution[tech] ?? 0);
  }
  expect(Object.values(aggregate).sort()).toEqual([4, 5, 5, 5, 5]);
});

it("published bank quotas accept three balanced sets", () => {
  const result = validateQuestionBankForPublication(fullBank(), technologies, [section]);
  expect(result.valid).toBe(true);
  expect(result.counts.EASY["Express"]).toBe(10);
});

it("selection avoids seen questions and safe output strips private fields", () => {
  const bank = fullBank();
  const firstEasy = new Set(bank.filter((candidate) => candidate.difficulty === "EASY").slice(0, 3).map((candidate) => candidate.id));
  const selected = selectStageQuestions(bank, "EASY", technologies, 1, firstEasy);
  expect(selected).toHaveLength(10);
  expect(selected.some((candidate) => firstEasy.has(candidate.id))).toBe(false);
  const safe = safeQuestionSet(selected) as unknown as Array<Record<string, unknown>>;
  for (const item of safe) {
    expect(item).not.toHaveProperty("correctOptionId");
    expect(item).not.toHaveProperty("explanation");
    expect(item).not.toHaveProperty("evidence");
    expect(item).not.toHaveProperty("primaryTechnology");
    expect(item).not.toHaveProperty("aiValidation");
  }
});

it("selection follows uneven publishable availability before repeating questions", () => {
  const twoTechnologies = ["A", "B"];
  const bank = [
    ...Array.from({ length: 15 }, (_, index) => question("ADVANCED", "A", index)),
    ...Array.from({ length: 15 }, (_, index) => question("ADVANCED", "B", index)),
  ];
  const seen = new Set<string>();
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const selected = selectStageQuestions(bank, "ADVANCED", twoTechnologies, attempt, seen);
    expect(selected.some((candidate) => seen.has(candidate.id))).toBe(false);
    selected.forEach((candidate) => seen.add(candidate.id));
  }
  expect(seen.size).toBe(30);
});

it("score boundaries enforce 80 percent for easy and 70 percent for medium and advanced", () => {
  expect(didPassStage("EASY", 7)).toBe(false);
  expect(didPassStage("EASY", 8)).toBe(true);
  expect(didPassStage("MEDIUM", 6)).toBe(false);
  expect(didPassStage("MEDIUM", 7)).toBe(true);
  expect(didPassStage("ADVANCED", 6)).toBe(false);
  expect(didPassStage("ADVANCED", 7)).toBe(true);
});

it("assessment resumes at the first level not yet passed", () => {
  expect(nextDifficultyFromPassed(new Set())).toBe("EASY");
  expect(nextDifficultyFromPassed(new Set(["EASY"]))).toBe("MEDIUM");
  expect(nextDifficultyFromPassed(new Set(["EASY", "MEDIUM"]))).toBe("ADVANCED");
  expect(nextDifficultyFromPassed(new Set(["EASY", "MEDIUM", "ADVANCED"]))).toBeNull();
});
