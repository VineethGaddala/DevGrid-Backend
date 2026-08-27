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
  const existingIds = new Set(existing.map((progress) => progress.nodeId));
  const hasActive = existing.some((progress) => progress.status === ProgressStatus.ACTIVE);
  const completedIds = new Set(
    existing.filter((progress) => progress.status === ProgressStatus.COMPLETED).map((progress) => progress.nodeId),
  );
  const firstIncompleteIndex = nodes.findIndex((node) => !completedIds.has(node.id));

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (!node) continue;
    if (existingIds.has(node.id)) {
      await tx.userNodeProgress.updateMany({
        where: { userPathId, nodeId: node.id },
        data: { nodeTitle: node.title, order: node.order },
      });
      continue;
    }
    await tx.userNodeProgress.create({
      data: {
        userPathId,
        nodeId: node.id,
        nodeTitle: node.title,
        order: node.order,
        status: !hasActive && index === Math.max(firstIncompleteIndex, 0)
          ? ProgressStatus.ACTIVE
          : ProgressStatus.LOCKED,
      },
    });
  }

  return tx.userNodeProgress.findMany({
    where: { userPathId, nodeId: { in: nodes.map((node) => node.id) } },
    orderBy: { order: "asc" },
  });
};
