import { randomUUID } from "crypto";
import type {
  LearningNode,
  LearningNodeType,
  LearningResource,
  LearningResourceType,
} from "../types/learningPath";

export class LearningNodeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LearningNodeValidationError";
  }
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Narrow unknown input to a plain object before reading its fields.
const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

// Treat non-string values as missing and trim whitespace from supplied text.
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

const normalizeNodeType = (value: unknown): LearningNodeType => {
  const raw = text(value).toUpperCase();
  if (!raw || raw === "LESSON") return "LESSON";
  if (raw === "PROJECT") return "PROJECT";
  throw new LearningNodeValidationError(`Unsupported nodeType "${raw}". Expected LESSON or PROJECT.`);
};

// Accept comma-separated technology names and remove blanks and duplicates.
export const normalizeTechnologyNames = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.flatMap((candidate) => text(candidate).split(",")).map((technology) => technology.trim()).filter(Boolean))];
};

const resourceTypes = new Set<LearningResourceType>(["VIDEO", "ARTICLE", "DOCUMENTATION"]);

// Validate resources and preserve their IDs when matching previously saved data.
const normalizeResources = (
  value: unknown,
  existing: LearningResource[] = [],
): LearningResource[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new LearningNodeValidationError("Node resources must be an array.");

  const resources = value.map((candidate, index) => {
    if (!isRecord(candidate)) {
      throw new LearningNodeValidationError(`Resource ${index + 1} must be an object.`);
    }
    const title = text(candidate.title);
    const url = text(candidate.url);
    const rawType = text(candidate.type).toUpperCase();
    if (!title || !url || !resourceTypes.has(rawType as LearningResourceType)) {
      throw new LearningNodeValidationError(`Resource ${index + 1} requires a title, URL, and supported type.`);
    }
    const matchingResource = existing.find((resource) =>
      resource.id === text(candidate.id)
      || (resource.url === url && resource.title === title),
    );
    return {
      id: text(candidate.id) || matchingResource?.id || randomUUID(),
      title,
      url,
      type: rawType as LearningResourceType,
      isPrimary: candidate.isPrimary === true,
    };
  });

  const videos = resources.filter((resource) => resource.type === "VIDEO");
  const primaryVideos = videos.filter((resource) => resource.isPrimary);
  if (primaryVideos.length > 1) {
    throw new LearningNodeValidationError("A node can have only one primary video.");
  }
  if (videos.length && !primaryVideos.length) {
    // Keep legacy "primary" titles working; otherwise use the first video.
    const legacyPrimary = videos.find((resource) => resource.title.toLowerCase() === "primary") ?? videos[0];
    if (legacyPrimary) legacyPrimary.isPrimary = true;
  }
  for (const resource of resources) {
    if (resource.type !== "VIDEO") resource.isPrimary = false;
  }
  return resources;
};

export const normalizeLearningNodes = (
  value: unknown,
  existingValue?: unknown,
): LearningNode[] => {
  if (!Array.isArray(value)) throw new LearningNodeValidationError("Learning nodes must be an array.");
  // Existing nodes are used only to retain IDs during edits; old data may use `name`.
  const existingNodes = Array.isArray(existingValue)
    ? existingValue.filter(isRecord).map((node) => ({
        id: text(node.id),
        order: typeof node.order === "number" ? node.order : 0,
        nodeType: text(node.nodeType).toUpperCase() === "PROJECT" ? "PROJECT" as const : "LESSON" as const,
        projectId: text(node.projectId) || null,
        title: text(node.title) || text(node.name),
        icon: text(node.icon),
        technologies: Array.isArray(node.technologies)
          ? normalizeTechnologyNames(node.technologies)
          : [text(node.name)].filter(Boolean),
        resources: normalizeResources(node.resources),
      }))
    : [];

  const nodes = value.map((candidate, index) => {
    if (!isRecord(candidate)) throw new LearningNodeValidationError(`Node ${index + 1} must be an object.`);
    const nodeType = normalizeNodeType(candidate.nodeType);
    const requestedOrder = Number.isInteger(candidate.order) ? candidate.order as number : index + 1;
    if (requestedOrder < 1) {
      throw new LearningNodeValidationError(`Node ${index + 1} order must be at least 1.`);
    }

    if (nodeType === "PROJECT") {
      const projectId = text(candidate.projectId);
      if (!uuidPattern.test(projectId)) {
        throw new LearningNodeValidationError(`Project node ${index + 1} requires a valid projectId.`);
      }
      if (Array.isArray(candidate.resources) && candidate.resources.length > 0) {
        throw new LearningNodeValidationError(`Project node ${index + 1} cannot contain lesson resources.`);
      }
      const matchingProjectNode = existingNodes.find((node) =>
        node.nodeType === "PROJECT"
        && (node.id === text(candidate.id) || node.projectId === projectId),
      );
      return {
        id: text(candidate.id) || matchingProjectNode?.id || randomUUID(),
        order: requestedOrder,
        nodeType: "PROJECT" as const,
        projectId,
        isProgressionRequirement: candidate.isProgressionRequirement !== false,
        title: text(candidate.title) || matchingProjectNode?.title || "Project",
        icon: text(candidate.icon) || "code_blocks",
        technologies: [],
        resources: [],
      };
    }

    const title = text(candidate.title) || text(candidate.name);
    const rawTechnologies = Array.isArray(candidate.technologies)
      ? candidate.technologies
      : [candidate.name];
    const technologies = normalizeTechnologyNames(rawTechnologies);
    if (!title || !technologies.length) {
      throw new LearningNodeValidationError(`Node ${index + 1} requires a title and at least one technology.`);
    }
    // Match by ID first, then by title and order to preserve IDs for older clients
    // that submit edited nodes without including their IDs.
    const matchingNode = existingNodes.find((node) =>
      node.nodeType === "LESSON"
      && (node.id === text(candidate.id)
        || (node.title.toLowerCase() === title.toLowerCase() && node.order === requestedOrder)),
    );
    return {
      id: text(candidate.id) || matchingNode?.id || randomUUID(),
      order: requestedOrder,
      nodeType: "LESSON" as const,
      projectId: null,
      isProgressionRequirement: true,
      title,
      icon: text(candidate.icon) || "school",
      technologies,
      resources: normalizeResources(candidate.resources, matchingNode?.resources),
    };
  }).sort((left, right) => left.order - right.order);

  // IDs and order values must be unambiguous within a path; resource IDs are
  // checked across all nodes because they are addressed at path scope.
  const allNodeIds = nodes.map((node) => node.id);
  const allResourceIds = nodes.flatMap((node) => node.resources.map((resource) => resource.id));
  const projectIds = nodes
    .filter((node) => node.nodeType === "PROJECT" && node.projectId)
    .map((node) => node.projectId as string);
  if (new Set(allNodeIds).size !== allNodeIds.length) {
    throw new LearningNodeValidationError("Node IDs must be unique within a path.");
  }
  if (new Set(allResourceIds).size !== allResourceIds.length) {
    throw new LearningNodeValidationError("Resource IDs must be unique within a path.");
  }
  if (new Set(nodes.map((node) => node.order)).size !== nodes.length) {
    throw new LearningNodeValidationError("Node order values must be unique within a path.");
  }
  if (new Set(projectIds).size !== projectIds.length) {
    throw new LearningNodeValidationError("The same project cannot be added twice to one learning path.");
  }
  if (nodes.length > 0 && nodes[0]?.nodeType === "PROJECT") {
    throw new LearningNodeValidationError("A project node cannot be the first node in a learning path.");
  }
  if (nodes.length > 0 && !nodes.some((node) => node.nodeType === "LESSON")) {
    throw new LearningNodeValidationError("A learning path must include at least one learning node.");
  }
  return nodes;
};

export const findLearningNode = (value: unknown, nodeId: string) =>
  // Normalize first so lookups also accept legacy node shapes and reject invalid data.
  normalizeLearningNodes(value).find((node) => node.id === nodeId) ?? null;

// The node is expected to have already been normalized by the caller.
export const findLearningResource = (node: LearningNode, resourceId: string) =>
  node.resources.find((resource) => resource.id === resourceId) ?? null;
