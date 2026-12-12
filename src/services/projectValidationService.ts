import type {
  NormalizedPathProjectInput,
  NormalizedProjectInput,
  ProjectModeValue,
  ProjectReferenceResource,
  ProjectStatusValue,
  RubricCriterion,
  RubricDimension,
  SupportedProjectStage,
} from "../types/project";

export class ProjectValidationError extends Error {
  code: string;
  details: Record<string, unknown>;

  constructor(message: string, code = "INVALID_PROJECT_INPUT", details: Record<string, unknown> = {}) {
    super(message);
    this.name = "ProjectValidationError";
    this.code = code;
    this.details = details;
  }
}

export const SUPPORTED_PROJECT_STAGES = new Set<SupportedProjectStage>(["FS_0", "FS_1"]);
export const PROJECT_MODES = new Set<ProjectModeValue>(["INDIVIDUAL", "GROUP"]);
export const PROJECT_STATUSES = new Set<ProjectStatusValue>(["DRAFT", "PUBLISHED", "ARCHIVED"]);
export const RUBRIC_DIMENSIONS = new Set<RubricDimension>([
  "FUNCTIONAL_COMPLETENESS",
  "CODE_ORGANIZATION",
  "REACT_IMPLEMENTATION",
  "BACKEND_ARCHITECTURE",
  "API_DESIGN",
  "DATABASE_DESIGN",
  "AUTH_AND_AUTHZ",
  "INPUT_VALIDATION",
  "ERROR_HANDLING",
  "SECURITY_FUNDAMENTALS",
  "TESTING",
  "MAINTAINABILITY",
  "DEPLOYMENT",
  "DOCUMENTATION",
]);
const RESOURCE_TYPES = new Set<ProjectReferenceResource["type"]>([
  "DOCUMENTATION",
  "ARTICLE",
  "VIDEO",
  "REPOSITORY",
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const trimmedText = (value: unknown) => (typeof value === "string" ? value.trim() : "");

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const PROJECT_INPUT_LIMITS = {
  titleMax: 200,
  descriptionMax: 2000,
  problemStatementMax: 10000,
  submissionInstructionsMax: 5000,
  listMaxItems: 30,
  listItemMaxLength: 500,
  rubricMaxItems: 30,
  rubricKeyMax: 100,
  rubricTitleMax: 150,
  rubricDescriptionMax: 1000,
  resourceMaxItems: 20,
  resourceTitleMax: 200,
  resourceUrlMax: 2048,
} as const;

export const isValidUuid = (value: unknown): value is string =>
  typeof value === "string" && uuidPattern.test(value.trim());

export const normalizeSlug = (rawSlug: unknown, fallbackTitle = ""): string => {
  const source = trimmedText(rawSlug) || trimmedText(fallbackTitle).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!source || source.length > 100 || !slugPattern.test(source)) {
    throw new ProjectValidationError(
      "Project slug must contain lowercase letters, numbers, and hyphens only.",
      "INVALID_PROJECT_SLUG",
    );
  }
  return source;
};

export const normalizeSupportedStage = (value: unknown): SupportedProjectStage => {
  const raw = trimmedText(value).toUpperCase().replace(/-/g, "_");
  if (!SUPPORTED_PROJECT_STAGES.has(raw as SupportedProjectStage)) {
    throw new ProjectValidationError(
      "Only FS_0 and FS_1 project stages are supported in this phase. FS_2 and later stages are not available.",
      "UNSUPPORTED_STAGE",
      { received: value ?? null, supported: [...SUPPORTED_PROJECT_STAGES] },
    );
  }
  return raw as SupportedProjectStage;
};

const normalizeStringList = (value: unknown, fieldName: string): string[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new ProjectValidationError(`${fieldName} must be an array of strings.`);
  }
  const items = value.map((item) => trimmedText(item)).filter(Boolean);
  if (items.length > PROJECT_INPUT_LIMITS.listMaxItems) {
    throw new ProjectValidationError(
      `${fieldName} cannot have more than ${PROJECT_INPUT_LIMITS.listMaxItems} items.`,
      "PROJECT_LIST_TOO_LONG",
    );
  }
  for (const item of items) {
    if (item.length > PROJECT_INPUT_LIMITS.listItemMaxLength) {
      throw new ProjectValidationError(
        `Each item in ${fieldName} must be ${PROJECT_INPUT_LIMITS.listItemMaxLength} characters or fewer.`,
        "PROJECT_FIELD_TOO_LONG",
      );
    }
  }
  return items;
};

const validatePublicHttpsUrl = (rawUrl: string): string | null => {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || isPrivateOrLocalHost(parsed.hostname)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
};

const isPrivateOrLocalHost = (hostname: string) => {
  const lower = hostname.toLowerCase();
  if (lower === "localhost" || lower.endsWith(".localhost") || lower.endsWith(".local")) return true;
  if (lower === "::1" || lower === "[::1]" || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80")) return true;
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (!ipv4Match) return false;
  const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
};

export const validateOptionalLiveUrl = (value: unknown): string | null => {
  const raw = trimmedText(value);
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ProjectValidationError("Live URL must be a valid https:// URL.", "INVALID_LIVE_URL");
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || isPrivateOrLocalHost(parsed.hostname)) {
    throw new ProjectValidationError(
      "Live URL must be a public https:// deployment URL.",
      "INVALID_LIVE_URL",
    );
  }
  return parsed.toString();
};

const normalizeRubric = (value: unknown): RubricCriterion[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new ProjectValidationError("Evaluation rubric must be an array.", "INVALID_RUBRIC");
  }
  if (value.length > PROJECT_INPUT_LIMITS.rubricMaxItems) {
    throw new ProjectValidationError(
      `Evaluation rubric cannot have more than ${PROJECT_INPUT_LIMITS.rubricMaxItems} criteria.`,
      "INVALID_RUBRIC",
    );
  }
  const keys = new Set<string>();
  return value.map((item, index) => {
    if (!isRecord(item)) {
      throw new ProjectValidationError(`Rubric criterion ${index + 1} must be an object.`, "INVALID_RUBRIC");
    }
    const title = trimmedText(item.title);
    const description = trimmedText(item.description);
    const dimension = trimmedText(item.dimension).toUpperCase() as RubricDimension;
    const key = trimmedText(item.key) || title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || `criterion-${index + 1}`;
    if (!title || !description) {
      throw new ProjectValidationError(`Rubric criterion ${index + 1} requires a title and description.`, "INVALID_RUBRIC");
    }
    if (
      title.length > PROJECT_INPUT_LIMITS.rubricTitleMax
      || description.length > PROJECT_INPUT_LIMITS.rubricDescriptionMax
      || key.length > PROJECT_INPUT_LIMITS.rubricKeyMax
    ) {
      throw new ProjectValidationError(`Rubric criterion "${title}" exceeds maximum allowed length.`, "INVALID_RUBRIC");
    }
    if (!RUBRIC_DIMENSIONS.has(dimension)) {
      throw new ProjectValidationError(`Rubric criterion "${title}" has an unsupported evaluation dimension.`, "INVALID_RUBRIC");
    }
    if (keys.has(key)) {
      throw new ProjectValidationError(`Duplicate rubric criterion key "${key}".`, "INVALID_RUBRIC");
    }
    keys.add(key);
    return {
      key,
      title,
      dimension,
      description,
      required: item.required !== false,
    };
  });
};

const normalizeReferenceResources = (value: unknown): ProjectReferenceResource[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new ProjectValidationError("Reference resources must be an array.", "INVALID_REFERENCE_RESOURCES");
  }
  if (value.length > PROJECT_INPUT_LIMITS.resourceMaxItems) {
    throw new ProjectValidationError(
      `Reference resources cannot exceed ${PROJECT_INPUT_LIMITS.resourceMaxItems} items.`,
      "INVALID_REFERENCE_RESOURCES",
    );
  }
  return value.map((item, index) => {
    if (!isRecord(item)) {
      throw new ProjectValidationError(`Reference resource ${index + 1} must be an object.`, "INVALID_REFERENCE_RESOURCES");
    }
    const title = trimmedText(item.title);
    const rawUrl = trimmedText(item.url);
    const rawType = (trimmedText(item.type) || "DOCUMENTATION").toUpperCase() as ProjectReferenceResource["type"];
    if (
      !title
      || title.length > PROJECT_INPUT_LIMITS.resourceTitleMax
      || !rawUrl
      || rawUrl.length > PROJECT_INPUT_LIMITS.resourceUrlMax
    ) {
      throw new ProjectValidationError(
        `Reference resource ${index + 1} requires a valid title and URL within length limits.`,
        "INVALID_REFERENCE_RESOURCES",
      );
    }
    const safeUrl = validatePublicHttpsUrl(rawUrl);
    if (!safeUrl) {
      throw new ProjectValidationError(
        `Reference resource ${index + 1} must use a public https:// URL.`,
        "INVALID_REFERENCE_RESOURCES",
      );
    }
    if (!RESOURCE_TYPES.has(rawType)) {
      throw new ProjectValidationError(`Reference resource ${index + 1} has an unsupported type.`, "INVALID_REFERENCE_RESOURCES");
    }
    return { title, url: safeUrl, type: rawType };
  });
};

export const normalizeProjectInput = (body: unknown): NormalizedProjectInput => {
  if (!isRecord(body)) {
    throw new ProjectValidationError("Project payload must be an object.");
  }
  const title = trimmedText(body.title);
  const description = trimmedText(body.description);
  const problemStatement = trimmedText(body.problemStatement);
  const submissionInstructions = trimmedText(body.submissionInstructions);
  if (!title || !description || !problemStatement || !submissionInstructions) {
    throw new ProjectValidationError(
      "Title, description, problem statement, and submission instructions are required.",
      "MISSING_PROJECT_FIELDS",
    );
  }
  if (
    title.length > PROJECT_INPUT_LIMITS.titleMax
    || description.length > PROJECT_INPUT_LIMITS.descriptionMax
    || problemStatement.length > PROJECT_INPUT_LIMITS.problemStatementMax
    || submissionInstructions.length > PROJECT_INPUT_LIMITS.submissionInstructionsMax
  ) {
    throw new ProjectValidationError(
      "One or more project text fields exceed the maximum allowed length.",
      "PROJECT_FIELD_TOO_LONG",
    );
  }
  const stage = normalizeSupportedStage(body.stage);
  const mode = (trimmedText(body.mode) || "INDIVIDUAL").toUpperCase() as ProjectModeValue;
  if (!PROJECT_MODES.has(mode)) {
    throw new ProjectValidationError("Project mode must be INDIVIDUAL or GROUP.", "INVALID_PROJECT_MODE");
  }
  const status = (trimmedText(body.status) || "DRAFT").toUpperCase() as ProjectStatusValue;
  if (!PROJECT_STATUSES.has(status)) {
    throw new ProjectValidationError("Project status must be DRAFT, PUBLISHED, or ARCHIVED.", "INVALID_PROJECT_STATUS");
  }

  return {
    slug: normalizeSlug(body.slug, title),
    title,
    description,
    problemStatement,
    learningObjectives: normalizeStringList(body.learningObjectives, "learningObjectives"),
    prerequisites: normalizeStringList(body.prerequisites, "prerequisites"),
    functionalRequirements: normalizeStringList(body.functionalRequirements, "functionalRequirements"),
    technicalRequirements: normalizeStringList(body.technicalRequirements, "technicalRequirements"),
    constraints: normalizeStringList(body.constraints, "constraints"),
    expectedDeliverables: normalizeStringList(body.expectedDeliverables, "expectedDeliverables"),
    evaluationRubric: normalizeRubric(body.evaluationRubric),
    referenceResources: normalizeReferenceResources(body.referenceResources),
    submissionInstructions,
    stage,
    mode,
    status,
    isAiReviewPilot: body.isAiReviewPilot === true,
    requiresGitHubActionsEvidence: body.requiresGitHubActionsEvidence === true,
  };
};

export const normalizePathProjectsInput = (value: unknown): NormalizedPathProjectInput[] => {
  if (!Array.isArray(value)) {
    throw new ProjectValidationError("Path projects must be an array.", "INVALID_PATH_PROJECTS");
  }
  const seenProjects = new Set<string>();
  const seenOrders = new Set<number>();

  const items = value.map((item, index) => {
    if (!isRecord(item)) {
      throw new ProjectValidationError(`Path project ${index + 1} must be an object.`, "INVALID_PATH_PROJECTS");
    }
    const projectId = trimmedText(item.projectId);
    if (!uuidPattern.test(projectId)) {
      throw new ProjectValidationError(`Path project ${index + 1} requires a valid projectId.`, "INVALID_PATH_PROJECTS");
    }
    const rawNodeId = item.nodeId === null || item.nodeId === undefined || item.nodeId === "" ? null : trimmedText(item.nodeId);
    if (rawNodeId !== null && !uuidPattern.test(rawNodeId)) {
      throw new ProjectValidationError(`Path project ${index + 1} has an invalid nodeId.`, "INVALID_PATH_PROJECTS");
    }
    const order = Number.isInteger(item.order) ? Number(item.order) : index + 1;
    if (order < 1) {
      throw new ProjectValidationError(`Path project ${index + 1} order must be at least 1.`, "INVALID_PATH_PROJECTS");
    }
    if (seenProjects.has(projectId)) {
      throw new ProjectValidationError("The same project cannot be attached twice to one learning path.", "DUPLICATE_PATH_PROJECT");
    }
    if (seenOrders.has(order)) {
      throw new ProjectValidationError("Path project order values must be unique within a path.", "DUPLICATE_PATH_PROJECT_ORDER");
    }
    seenProjects.add(projectId);
    seenOrders.add(order);

    const stage = item.stage === undefined || item.stage === null || item.stage === ""
      ? undefined
      : normalizeSupportedStage(item.stage);
    return {
      projectId,
      nodeId: rawNodeId,
      order,
      ...(stage ? { stage } : {}),
      isProgressionRequirement: item.isProgressionRequirement !== false,
      requireNodeAssessmentBeforeSubmit: item.requireNodeAssessmentBeforeSubmit === true,
    };
  });

  const sorted = items.sort((left, right) => left.order - right.order);
  if (sorted.every((item) => item.stage !== undefined)) {
    let seenFs1 = false;
    for (const item of sorted) {
      if (item.stage === "FS_1") {
        seenFs1 = true;
      } else if (seenFs1) {
        throw new ProjectValidationError(
          "FS_0 projects must be ordered before FS_1 projects.",
          "INVALID_STAGE_ORDER",
        );
      }
    }
  }
  return sorted;
};
