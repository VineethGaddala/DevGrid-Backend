import assert from "node:assert/strict";
import test from "node:test";
import { generateQuestionCandidates, GroqRequestError, validateQuestionCandidate, validateQuestionCandidates } from "./groqAssessmentService";

const section = { id: "section-1", sequence: 1, startMs: 0, endMs: 5000, text: "A closure retains access to its lexical environment." };

test("generator requests structured Groq output and parses candidates", async () => {
  process.env.GROQ_API_KEY = "test-key";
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
  assert.equal(result[0]?.correctOptionIndex, 0);
  assert.deepEqual(result[0]?.options, [{ text: "Lexical scope" }, { text: "Only globals" }, { text: "DOM state" }, { text: "No state" }]);
  assert.equal(requestBody.response_format.type, "json_schema");
  assert.equal(requestBody.response_format.json_schema.strict, true);
  assert.ok(requestBody.response_format.json_schema.schema.properties.questions.items.properties.option4);
  assert.equal(requestBody.response_format.json_schema.schema.properties.questions.items.properties.options, undefined);
  assert.equal(JSON.parse(requestBody.messages[1].content).technologyQuotas.JavaScript, 1);
  assert.equal(JSON.parse(requestBody.messages[1].content).questionTypeQuotas.CONCEPTUAL_MCQ, 1);
  assert.match(requestBody.messages[0].content, /transferable technical topics/);
  assert.match(requestBody.messages[0].content, /Never ask what the video/);
  assert.match(requestBody.messages[0].content, /DEBUGGING_MCQ/);
  assert.match(requestBody.messages[0].content, /Never generate CODE_OUTPUT_MCQ/);
  assert.equal(requestBody.max_completion_tokens, 32768);
});

test("validator is a separate structured request", async () => {
  process.env.GROQ_API_KEY = "test-key";
  const client = { post: async () => ({ data: { choices: [{ message: { content: JSON.stringify({
    grounded: true, answerCorrect: true, difficultyAppropriate: true, technologyAppropriate: true, unambiguous: true, issues: [],
  }) } }] } }) };
  const result = await validateQuestionCandidate({
    candidate: { primaryTechnology: "JavaScript", relatedTechnologies: [], difficulty: "EASY", type: "CONCEPTUAL_MCQ", prompt: "What is retained?", codeSnippet: null, options: [{ text: "Scope" }, { text: "DOM" }, { text: "CSS" }, { text: "Nothing" }], correctOptionIndex: 0, explanation: "Scope", evidenceSectionIds: [section.id] },
    targetTechnology: "JavaScript", targetDifficulty: "EASY", evidence: [section],
  }, client);
  assert.equal(result.unambiguous, true);
});

test("difficulty validation batches return one result per candidate ID", async () => {
  process.env.GROQ_API_KEY = "test-key";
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
  assert.equal(results[0]?.candidateId, "candidate-1");
  assert.equal(JSON.parse(requestBody.messages[1].content).evidenceSections.length, 1);
});

test("429 errors preserve retry-after for the outbox worker", async () => {
  process.env.GROQ_API_KEY = "test-key";
  const client = { post: async () => { throw { response: { status: 429, headers: { "retry-after": "2" } } }; } };
  await assert.rejects(
    () => generateQuestionCandidates({
      technologies: ["JavaScript"], technologyQuotas: { JavaScript: 1 },
      questionTypeQuotas: { CONCEPTUAL_MCQ: 1, DEBUGGING_MCQ: 0 }, difficulty: "EASY", count: 1,
      sections: [section], excludedQuestions: [],
    }, client),
    (error: unknown) => error instanceof GroqRequestError && error.retryable && error.retryAfterMs === 2000,
  );
});

test("Groq schema-generation failures are retryable by the outbox worker", async () => {
  process.env.GROQ_API_KEY = "test-key";
  const client = { post: async () => { throw { response: { status: 400, headers: {}, data: { error: {
    code: "json_validate_failed",
    type: "invalid_request_error",
    message: "Generated JSON does not match the expected schema.",
  } } } }; } };
  await assert.rejects(
    () => generateQuestionCandidates({
      technologies: ["JavaScript"], technologyQuotas: { JavaScript: 1 },
      questionTypeQuotas: { CONCEPTUAL_MCQ: 1, DEBUGGING_MCQ: 0 }, difficulty: "MEDIUM", count: 1,
      sections: [section], excludedQuestions: [],
    }, client),
    (error: unknown) => error instanceof GroqRequestError
      && error.retryable
      && error.retryAfterMs === 5000
      && error.message.includes("Generated JSON does not match"),
  );
});
