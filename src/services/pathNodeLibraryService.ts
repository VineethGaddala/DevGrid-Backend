import { Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/prisma";
import type { LearningNode } from "../types/learningPath";

const inputJson = (value: unknown) => value as Prisma.InputJsonValue;

export const pathNodesInclude = {
  pathNodes: {
    orderBy: { order: "asc" },
    include: { node: { include: { resources: { orderBy: { createdAt: "asc" } } } } },
  },
} as const;

type StoredPathNode = {
  order: number;
  node: {
    id: string;
    title: string;
    icon: string;
    technologies: string[];
    resources: Array<{ id: string; title: string; url: string; type: string; isPrimary: boolean }>;
  };
};

export const toLearningNodes = (pathNodes: StoredPathNode[]): LearningNode[] => pathNodes.map(({ order, node }) => ({
  id: node.id,
  order,
  title: node.title,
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

const rebuildSnapshots = async (tx: Prisma.TransactionClient, pathIds: string[]) => {
  if (!pathIds.length) return;
  const paths = await tx.path.findMany({
    where: { id: { in: pathIds } },
    select: { id: true, pathNodes: pathNodesInclude.pathNodes },
  });
  for (const path of paths) {
    const nodes = toLearningNodes(path.pathNodes);
    await tx.path.update({ where: { id: path.id }, data: { technologiesJson: inputJson(nodes) } });
  }
};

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
      await tx.resourceAssessment.update({
        where: { id: assessment.id },
        data: {
          resourceUrlSnapshot: resource.url,
          nodeTechnologies: node.technologies,
          status: "DRAFT",
          publishedAt: null,
          publishedById: null,
          generationError: "The shared node changed; transcript and bank review are required.",
        },
      });
      await tx.assessmentAttempt.updateMany({ where: { resourceAssessmentId: assessment.id, status: "IN_PROGRESS" }, data: { status: "INVALIDATED" } });
    }
  }
};

export const syncSharedPathNodes = async (
  tx: Prisma.TransactionClient,
  pathId: string,
  roleId: string,
  nodes: LearningNode[],
) => {
  const changedNodeIds = new Set(nodes.map((node) => node.id));
  for (const node of nodes) {
    const existing = await tx.learningNode.findUnique({ where: { id: node.id }, select: { roleId: true } });
    if (existing && existing.roleId !== roleId) {
      throw new SharedNodeError("A learning node can only be shared by paths under the same role.");
    }
    if (existing) {
      await tx.learningNode.update({
        where: { id: node.id },
        data: { title: node.title, icon: node.icon, technologies: node.technologies },
      });
      await tx.learningResource.deleteMany({ where: { nodeId: node.id } });
    } else {
      await tx.learningNode.create({
        data: { id: node.id, roleId, title: node.title, icon: node.icon, technologies: node.technologies },
      });
    }
    if (node.resources.length) {
      await tx.learningResource.createMany({
        data: node.resources.map((resource) => ({
          id: resource.id,
          nodeId: node.id,
          title: resource.title,
          url: resource.url,
          type: resource.type,
          isPrimary: resource.isPrimary,
        })),
      });
    }
  }

  // Recreate placements so reordering cannot violate the unique path/order key.
  await tx.pathNode.deleteMany({ where: { pathId } });
  if (nodes.length) {
    await tx.pathNode.createMany({ data: nodes.map((node) => ({ pathId, nodeId: node.id, order: node.order })) });
  }

  const affectedPaths = await tx.pathNode.findMany({
    where: { nodeId: { in: [...changedNodeIds] } },
    select: { pathId: true },
  });
  await revalidateSharedAssessments(tx, [...changedNodeIds]);
  await rebuildSnapshots(tx, [...new Set([pathId, ...affectedPaths.map((entry) => entry.pathId)])]);
};

export const getPathNodes = async (pathId: string) => {
  const path = await prisma.path.findUnique({
    where: { id: pathId },
    select: { pathNodes: pathNodesInclude.pathNodes },
  });
  return path ? toLearningNodes(path.pathNodes) : null;
};
