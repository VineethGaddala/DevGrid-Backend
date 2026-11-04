import { afterEach, expect, it, vi } from "vitest";
import { generateQuestionCandidates, GroqRequestError, validateQuestionCandidates } from "./groqAssessmentService";

const section = { id: "section-1", sequence: 1, startMs: 0, endMs: 5000, text: "A closure retains access to its lexical environment." };

afterEach(() => {
  vi.unstubAllEnvs();
});

const expectGroqError = async (operation: Promise<unknown>, checks: (error: unknown) => void) => {
  let caught: unknown;
  try {
    await operation;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(GroqRequestError);
  checks(caught);
};

it("generator requests structured Groq output and parses candidates", async () => {
  vi.stubEnv("GROQ_API_KEY", "test-key");
  let requestBody: any;
  const client = { post: async (_url: string, body: unknown) => {
    requestBody = body;
    return { data: { choices: [{ message: { content: JSON.stringify({ questions: [{
      primaryTechnology: "JavaScript", relatedTechnologies: [], difficulty: "EASY", type: "CONCEPTUAL_MCQ",
      prompt: "What does a closure retain?", codeSnippet: null,
      option1: "Lexical scope", option2: "Only globals", option3: "DOM state", option4: "No state",
      correctOptionIndex: 0, explanation: "It retains lexical scope.", evidenceSectionIds: ["section-1"],
    }] }) } }] } };
  } };
  const result = await generateQuestionCandidates({
    technologies: ["JavaScript"], technologyQuotas: { JavaScript: 1 },
    questionTypeQuotas: { CONCEPTUAL_MCQ: 1, DEBUGGING_MCQ: 0 }, difficulty: "EASY", count: 1,
    sections: [section], excludedQuestions: [],
  }, client);
  expect(result[0]?.correctOptionIndex).toBe(0);
  expect(result[0]?.options).toEqual([{ text: "Lexical scope" }, { text: "Only globals" }, { text: "DOM state" }, { text: "No state" }]);
  expect(requestBody.response_format.type).toBe("json_schema");
  expect(requestBody.response_format.json_schema.strict).toBe(true);
  expect(requestBody.response_format.json_schema.schema.properties.questions.items.properties.option4).toBeDefined();
  expect(requestBody.response_format.json_schema.schema.properties.questions.items.properties.options).toBeUndefined();
  expect(JSON.parse(requestBody.messages[1].content).technologyQuotas.JavaScript).toBe(1);
  expect(JSON.parse(requestBody.messages[1].content).questionTypeQuotas.CONCEPTUAL_MCQ).toBe(1);
  expect(requestBody.messages[0].content).toMatch(/transferable technical topics/);
  expect(requestBody.messages[0].content).toMatch(/Never ask what the video/);
  expect(requestBody.messages[0].content).toMatch(/DEBUGGING_MCQ/);
  expect(requestBody.messages[0].content).toMatch(/Never generate CODE_OUTPUT_MCQ/);
  expect(requestBody.max_completion_tokens).toBe(32768);
});

it("validator sends a batch as a separate structured request", async () => {
  vi.stubEnv("GROQ_API_KEY", "test-key");
  let requestBody: any;
  const client = { post: async (_url: string, body: unknown) => {
    requestBody = body;
    return { data: { choices: [{ message: { content: JSON.stringify({ results: [{
      candidateId: "candidate-1", grounded: true, answerCorrect: true, difficultyAppropriate: true,
      technologyAppropriate: true, unambiguous: true, issues: [],
    }] }) } }] } };
  } };
  const candidate = {
    primaryTechnology: "JavaScript", relatedTechnologies: [], difficulty: "EASY" as const,
    type: "CONCEPTUAL_MCQ" as const, prompt: "What is retained?", codeSnippet: null,
    options: [{ text: "Scope" }, { text: "DOM" }, { text: "CSS" }, { text: "Nothing" }],
    correctOptionIndex: 0, explanation: "Scope", evidenceSectionIds: [section.id],
  };
  const result = await validateQuestionCandidates({
    difficulty: "EASY",
    candidates: [{ candidateId: "candidate-1", candidate }],
    evidenceSections: [section],
  }, client);

  expect(result).toEqual([{
    candidateId: "candidate-1", grounded: true, answerCorrect: true,
    difficultyAppropriate: true, technologyAppropriate: true, unambiguous: true, issues: [],
  }]);
  expect(requestBody.response_format.json_schema.name).toBe("assessment_question_batch_validation");
  expect(JSON.parse(requestBody.messages[1].content).candidates[0].candidateId).toBe("candidate-1");
});

it("difficulty validation batches return one result per candidate ID", async () => {
  vi.stubEnv("GROQ_API_KEY", "test-key");
  let requestBody: any;
  const client = { post: async (_url: string, body: unknown) => {
    requestBody = body;
    return { data: { choices: [{ message: { content: JSON.stringify({ results: [{
      candidateId: "candidate-1", grounded: true, answerCorrect: true, difficultyAppropriate: true,
      technologyAppropriate: true, unambiguous: true, issues: [],
    }] }) } }] } };
  } };
  const candidate = { primaryTechnology: "JavaScript", relatedTechnologies: [], difficulty: "EASY" as const, type: "CONCEPTUAL_MCQ" as const, prompt: "What is retained?", codeSnippet: null, options: [{ text: "Scope" }, { text: "DOM" }, { text: "CSS" }, { text: "Nothing" }], correctOptionIndex: 0, explanation: "Scope", evidenceSectionIds: [section.id] };
  const results = await validateQuestionCandidates({ difficulty: "EASY", candidates: [{ candidateId: "candidate-1", candidate }], evidenceSections: [section] }, client);
  expect(results[0]?.candidateId).toBe("candidate-1");
  expect(JSON.parse(requestBody.messages[1].content).evidenceSections).toHaveLength(1);
});

it("429 errors preserve retry-after for the outbox worker", async () => {
  vi.stubEnv("GROQ_API_KEY", "test-key");
  const client = { post: async () => { throw { response: { status: 429, headers: { "retry-after": "2" } } }; } };
  await expectGroqError(
    generateQuestionCandidates({
      technologies: ["JavaScript"], technologyQuotas: { JavaScript: 1 },
      questionTypeQuotas: { CONCEPTUAL_MCQ: 1, DEBUGGING_MCQ: 0 }, difficulty: "EASY", count: 1,
      sections: [section], excludedQuestions: [],
    }, client),
    (error) => {
      expect(error).toMatchObject({ retryable: true, retryAfterMs: 2000 });
    },
  );
});

it("Groq schema-generation failures are retryable by the outbox worker", async () => {
  vi.stubEnv("GROQ_API_KEY", "test-key");
  const client = { post: async () => { throw { response: { status: 400, headers: {}, data: { error: {
    code: "json_validate_failed",
    type: "invalid_request_error",
    message: "Generated JSON does not match the expected schema.",
  } } } }; } };
  await expectGroqError(
    generateQuestionCandidates({
      technologies: ["JavaScript"], technologyQuotas: { JavaScript: 1 },
      questionTypeQuotas: { CONCEPTUAL_MCQ: 1, DEBUGGING_MCQ: 0 }, difficulty: "MEDIUM", count: 1,
      sections: [section], excludedQuestions: [],
    }, client),
    (error) => {
      expect(error).toMatchObject({ retryable: true, retryAfterMs: 5000 });
      expect((error as Error).message).toContain("Generated JSON does not match");
    },
  );
});
