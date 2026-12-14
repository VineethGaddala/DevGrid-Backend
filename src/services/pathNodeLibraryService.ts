import { Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/prisma";
import type { LearningNode, LearningNodeProjectSummary } from "../types/learningPath";

export const pathNodesInclude = {
  pathNodes: {
    orderBy: { order: "asc" },
    include: {
      node: {
        include: {
          resources: { orderBy: { createdAt: "asc" } },
          project: {
            select: {
              id: true,
              slug: true,
              title: true,
              description: true,
              stage: true,
              mode: true,
              status: true,
              roleId: true,
              isAiReviewPilot: true,
              requiresAutomatedTests: true,
              requiresGitHubActionsEvidence: true,
            },
          },
        },
      },
    },
  },
} as const;

type StoredPathNode = {
  order: number;
  isProgressionRequirement?: boolean;
  node: {
    id: string;
    nodeType?: "LESSON" | "PROJECT";
    projectId?: string | null;
    project?: LearningNodeProjectSummary | null;
    title: string;
    icon: string;
    technologies: string[];
    resources: Array<{ id: string; title: string; url: string; type: string; isPrimary: boolean }>;
  };
};

export const toLearningNodes = (pathNodes: StoredPathNode[]): LearningNode[] => pathNodes.map(({ order, isProgressionRequirement, node }) => ({
  id: node.id,
  order,
  nodeType: node.nodeType ?? "LESSON",
  projectId: node.projectId ?? null,
  isProgressionRequirement: isProgressionRequirement ?? true,
  project: node.project ?? null,
  title: node.project?.title ?? node.title,
  icon: node.icon,
  technologies: node.technologies,
  resources: node.resources.map((resource) => ({
    id: resource.id,
    title: resource.title,
    url: resource.url,
    type: resource.type as LearningNode["resources"][number]["type"],
    isPrimary: resource.isPrimary,
  })),
}));

export class SharedNodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SharedNodeError";
  }
}

const revalidateSharedAssessments = async (tx: Prisma.TransactionClient, nodeIds: string[]) => {
  if (!nodeIds.length) return;
  const assessments = await tx.resourceAssessment.findMany({ where: { nodeId: { in: nodeIds } } });
  for (const assessment of assessments) {
    const resource = await tx.learningResource.findUnique({ where: { id: assessment.resourceId }, include: { node: true } });
    const node = resource?.node;
    const technologiesChanged = !node
      || node.technologies.length !== assessment.nodeTechnologies.length
      || node.technologies.some((technology, index) => technology !== assessment.nodeTechnologies[index]);
    if (!resource || !node || node.id !== assessment.nodeId || resource.type !== "VIDEO") {
      await tx.resourceAssessment.update({ where: { id: assessment.id }, data: { status: "ARCHIVED", publishedAt: null, publishedById: null } });
      await tx.assessmentAttempt.updateMany({ where: { resourceAssessmentId: assessment.id, status: "IN_PROGRESS" }, data: { status: "INVALIDATED" } });
    } else if (resource.url !== assessment.resourceUrlSnapshot || technologiesChanged) {
      // Remove stale assessment (cascades to AssessmentAttempt / stages / integrity events)
      // so admins do not see outdated DRAFT transcripts or question banks in the workspace.
      await tx.resourceAssessment.delete({ where: { id: assessment.id } });
    }
  }
};

export const syncSharedPathNodes = async (
  tx: Prisma.TransactionClient,
  pathId: string,
  roleId: string,
  nodes: LearningNode[],
) => {
  const projectNodes = nodes.filter((node) => node.nodeType === "PROJECT");
  const projectIds = projectNodes.map((node) => node.projectId).filter((id): id is string => Boolean(id));
  const projectById = new Map<string, { id: string; title: string; status: string; stage: string }>();

  if (projectIds.length > 0) {
    const projects = await tx.project.findMany({
      where: { id: { in: projectIds } },
      select: { id: true, title: true, status: true, stage: true },
    });
    if (projects.length !== projectIds.length) {
      throw new SharedNodeError("One or more selected projects do not exist.");
    }
    for (const project of projects) {
      if (project.status === "ARCHIVED") {
        throw new SharedNodeError("Archived projects cannot be assigned to a learning path.");
      }
      projectById.set(project.id, project);
    }

    let seenFs1 = false;
    for (const node of projectNodes) {
      const project = node.projectId ? projectById.get(node.projectId) : undefined;
      if (!project) continue;
      if (project.stage === "FS_1") {
        seenFs1 = true;
      } else if (seenFs1) {
        throw new SharedNodeError("FS_0 project nodes must be ordered before FS_1 project nodes.");
      }
    }
  }

  const changedLessonNodeIds = new Set<string>();
  for (const node of nodes) {
    const existing = await tx.learningNode.findUnique({
      where: { id: node.id },
      select: { roleId: true, nodeType: true },
    });
    if (existing && existing.roleId !== roleId) {
      throw new SharedNodeError("A learning node can only be shared by paths under the same role.");
    }
    if (existing && existing.nodeType !== node.nodeType) {
      throw new SharedNodeError("Cannot change an existing node's type between LESSON and PROJECT.");
    }

    if (node.nodeType === "PROJECT") {
      const linkedProject = node.projectId ? projectById.get(node.projectId) : undefined;
      if (!linkedProject) {
        throw new SharedNodeError("Project node requires a valid projectId.");
      }
      if (existing) {
        await tx.learningNode.update({
          where: { id: node.id },
          data: {
            nodeType: "PROJECT",
            projectId: linkedProject.id,
            title: linkedProject.title,
            icon: node.icon || "code_blocks",
            technologies: [],
          },
        });
      } else {
        await tx.learningNode.create({
          data: {
            id: node.id,
            roleId,
            nodeType: "PROJECT",
            projectId: linkedProject.id,
            title: linkedProject.title,
            icon: node.icon || "code_blocks",
            technologies: [],
          },
        });
      }
      continue;
    }

    changedLessonNodeIds.add(node.id);
    if (existing) {
      await tx.learningNode.update({
        where: { id: node.id },
        data: { nodeType: "LESSON", projectId: null, title: node.title, icon: node.icon, technologies: node.technologies },
      });
    } else {
      await tx.learningNode.create({
        data: { id: node.id, roleId, nodeType: "LESSON", projectId: null, title: node.title, icon: node.icon, technologies: node.technologies },
      });
    }

    const existingResources = existing
      ? await tx.learningResource.findMany({
          where: { nodeId: node.id },
          select: { id: true },
        })
      : [];
    const existingResourceIds = new Set(existingResources.map((resource) => resource.id));
    const nextResourceIds = node.resources.map((resource) => resource.id);

    if (existing) {
      await tx.learningResource.deleteMany({
        where: nextResourceIds.length
          ? { nodeId: node.id, id: { notIn: nextResourceIds } }
          : { nodeId: node.id },
      });
    }

    const resourcesToCreate: Array<{
      id: string;
      nodeId: string;
      title: string;
      url: string;
      type: string;
      isPrimary: boolean;
    }> = [];

    for (const resource of node.resources) {
      if (existingResourceIds.has(resource.id)) {
        await tx.learningResource.update({
          where: { id: resource.id },
          data: {
            title: resource.title,
            url: resource.url,
            type: resource.type,
            isPrimary: resource.isPrimary,
          },
        });
      } else {
        resourcesToCreate.push({
          id: resource.id,
          nodeId: node.id,
          title: resource.title,
          url: resource.url,
          type: resource.type,
          isPrimary: resource.isPrimary,
        });
      }
    }

    if (resourcesToCreate.length) {
      await tx.learningResource.createMany({
        data: resourcesToCreate,
      });
    }
  }

  // Recreate placements so reordering cannot violate the unique path/order key.
  await tx.pathNode.deleteMany({ where: { pathId } });
  if (nodes.length) {
    await tx.pathNode.createMany({
      data: nodes.map((node) => ({
        pathId,
        nodeId: node.id,
        order: node.order,
        isProgressionRequirement: node.nodeType === "PROJECT" ? node.isProgressionRequirement !== false : true,
      })),
    });
  }

  await revalidateSharedAssessments(tx, [...changedLessonNodeIds]);
};

export const getPathNodes = async (pathId: string) => {
  const path = await prisma.path.findUnique({
    where: { id: pathId },
    select: { pathNodes: pathNodesInclude.pathNodes },
  });
  return path ? toLearningNodes(path.pathNodes) : null;
};
