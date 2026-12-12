import { Prisma, ProgressStatus } from "../generated/prisma/client";
import type { LearningNode } from "../types/learningPath";

export const syncNodeProgress = async (
  tx: Prisma.TransactionClient,
  userPathId: string,
  nodes: LearningNode[],
) => {
  const existing = await tx.userNodeProgress.findMany({
    where: { userPathId },
    orderBy: { order: "asc" },
  });
  const existingByNodeId = new Map(existing.map((progress) => [progress.nodeId, progress]));
  const hasActive = existing.some((progress) => progress.status === ProgressStatus.ACTIVE);
  const completedIds = new Set(
    existing.filter((progress) => progress.status === ProgressStatus.COMPLETED).map((progress) => progress.nodeId),
  );
  const firstIncompleteIndex = nodes.findIndex((node) => !completedIds.has(node.id));

  const toCreate: Array<{
    userPathId: string;
    nodeId: string;
    nodeTitle: string;
    order: number;
    isProgressionRequirement: boolean;
    status: ProgressStatus;
  }> = [];
  let hasWrites = false;

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (!node) continue;
    const isRequired = node.nodeType === "PROJECT" ? node.isProgressionRequirement !== false : true;
    const existingEntry = existingByNodeId.get(node.id);
    if (existingEntry) {
      if (
        existingEntry.nodeTitle !== node.title
        || existingEntry.order !== node.order
        || existingEntry.isProgressionRequirement !== isRequired
      ) {
        hasWrites = true;
        await tx.userNodeProgress.updateMany({
          where: { userPathId, nodeId: node.id },
          data: {
            nodeTitle: node.title,
            order: node.order,
            isProgressionRequirement: isRequired,
          },
        });
      }
      continue;
    }

    hasWrites = true;
    toCreate.push({
      userPathId,
      nodeId: node.id,
      nodeTitle: node.title,
      order: node.order,
      isProgressionRequirement: isRequired,
      status: !hasActive && index === Math.max(firstIncompleteIndex, 0) && node.nodeType !== "PROJECT"
        ? ProgressStatus.ACTIVE
        : ProgressStatus.LOCKED,
    });
  }

  if (toCreate.length > 0) {
    await tx.userNodeProgress.createMany({
      data: toCreate,
      skipDuplicates: true,
    });
  }

  if (!hasWrites) {
    const nodeIds = new Set(nodes.map((node) => node.id));
    return existing.filter((entry) => nodeIds.has(entry.nodeId));
  }

  return tx.userNodeProgress.findMany({
    where: { userPathId, nodeId: { in: nodes.map((node) => node.id) } },
    orderBy: { order: "asc" },
  });
};
