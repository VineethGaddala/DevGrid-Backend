export type SupportedProjectStage = "FS_0" | "FS_1";
export type ProjectModeValue = "INDIVIDUAL" | "GROUP";
export type ProjectStatusValue = "DRAFT" | "PUBLISHED" | "ARCHIVED";

export type RubricDimension =
  | "FUNCTIONAL_COMPLETENESS"
  | "CODE_ORGANIZATION"
  | "REACT_IMPLEMENTATION"
  | "BACKEND_ARCHITECTURE"
  | "API_DESIGN"
  | "DATABASE_DESIGN"
  | "AUTH_AND_AUTHZ"
  | "INPUT_VALIDATION"
  | "ERROR_HANDLING"
  | "SECURITY_FUNDAMENTALS"
  | "TESTING"
  | "MAINTAINABILITY"
  | "DEPLOYMENT"
  | "DOCUMENTATION";

export interface RubricCriterion {
  key: string;
  title: string;
  dimension: RubricDimension;
  description: string;
  required: boolean;
}

export interface ProjectReferenceResource {
  title: string;
  url: string;
  type: "DOCUMENTATION" | "ARTICLE" | "VIDEO" | "REPOSITORY";
}

export interface NormalizedProjectInput {
  slug: string;
  title: string;
  description: string;
  problemStatement: string;
  learningObjectives: string[];
  prerequisites: string[];
  functionalRequirements: string[];
  technicalRequirements: string[];
  constraints: string[];
  expectedDeliverables: string[];
  evaluationRubric: RubricCriterion[];
  referenceResources: ProjectReferenceResource[];
  submissionInstructions: string;
  stage: SupportedProjectStage;
  mode: ProjectModeValue;
  status: ProjectStatusValue;
  isAiReviewPilot: boolean;
  requiresGitHubActionsEvidence: boolean;
}

export interface NormalizedPathProjectInput {
  projectId: string;
  nodeId: string | null;
  order: number;
  stage?: SupportedProjectStage;
  isProgressionRequirement: boolean;
  requireNodeAssessmentBeforeSubmit: boolean;
}
