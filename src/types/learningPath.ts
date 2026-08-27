export type LearningResourceType = "VIDEO" | "ARTICLE" | "DOCUMENTATION";

export interface LearningResource {
  id: string;
  title: string;
  url: string;
  type: LearningResourceType;
  isPrimary: boolean;
}

export interface LearningNode {
  id: string;
  order: number;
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
