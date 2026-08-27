export type AssessmentDifficultyName = "EASY" | "MEDIUM" | "ADVANCED";
export type AssessmentQuestionType = "CONCEPTUAL_MCQ" | "CODE_OUTPUT_MCQ" | "DEBUGGING_MCQ";

export interface TranscriptSection {
  id: string;
  sequence: number;
  startMs: number;
  endMs: number;
  text: string;
}

export interface AssessmentQuestionOption {
  id: string;
  text: string;
}

export interface AssessmentQuestion {
  id: string;
  primaryTechnology: string;
  relatedTechnologies: string[];
  difficulty: AssessmentDifficultyName;
  type: AssessmentQuestionType;
  prompt: string;
  codeSnippet?: string | null;
  options: AssessmentQuestionOption[];
  correctOptionId: string;
  explanation: string;
  evidence: Array<{ sectionId: string; startMs: number; endMs: number }>;
  aiValidation: {
    status: "PASSED" | "FAILED";
    grounded: boolean;
    answerCorrect: boolean;
    difficultyAppropriate: boolean;
    technologyAppropriate: boolean;
    unambiguous?: boolean;
    issues: string[];
  };
  generation?: {
    provider: "groq";
    generatorModel: string;
    validatorModel: string;
    promptVersion: string;
    generatedAt: string;
    fingerprint: string;
  };
  adminReview: {
    status: "PENDING" | "APPROVED" | "REJECTED";
    editedAt?: string | null;
    reviewedById?: string | null;
  };
}

export interface SafeAssessmentQuestion {
  id: string;
  type: AssessmentQuestionType;
  prompt: string;
  codeSnippet?: string | null;
  options: AssessmentQuestionOption[];
}
