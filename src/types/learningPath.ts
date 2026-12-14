export type LearningResourceType = "VIDEO" | "ARTICLE" | "DOCUMENTATION";
export type LearningNodeType = "LESSON" | "PROJECT";

export interface LearningResource {
  id: string;
  title: string;
  url: string;
  type: LearningResourceType;
  isPrimary: boolean;
}

export interface LearningNodeProjectSummary {
  id: string;
  slug: string;
  title: string;
  description: string;
  stage: "FS_0" | "FS_1";
  mode: "INDIVIDUAL" | "GROUP";
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  roleId: string | null;
  isAiReviewPilot: boolean;
  requiresAutomatedTests: boolean;
  requiresGitHubActionsEvidence: boolean;
}

export interface LearningNode {
  id: string;
  order: number;
  nodeType: LearningNodeType;
  projectId?: string | null;
  isProgressionRequirement?: boolean;
  project?: LearningNodeProjectSummary | null;
  title: string;
  icon: string;
  technologies: string[];
  resources: LearningResource[];
}

// Input-only compatibility shape for paths created before learning nodes existed.
export interface LegacyPathTechnology {
  order?: number;
  name: string;
  icon?: string;
  resources?: Array<Partial<LearningResource> & { title?: string; url?: string; type?: string }>;
}
