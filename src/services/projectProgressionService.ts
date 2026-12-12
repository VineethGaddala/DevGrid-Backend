import { Prisma, ProgressStatus, UserProjectStatus } from "../generated/prisma/client";
import { prisma, type DatabaseClient } from "../lib/prisma";
import type { LearningNode } from "../types/learningPath";
import type { SupportedProjectStage } from "../types/project";
import { syncNodeProgress } from "./nodeProgressService";

export interface PathProjectProgressRule {
  id: string;
  projectId: string;
  nodeId: string | null;
  order: number;
  stage: SupportedProjectStage;
  isProgressionRequirement: boolean;
  requireNodeAssessmentBeforeSubmit: boolean;
}

export interface NodeProgressState {
  id: string;
  nodeId: string;
  nodeTitle: string;
  order: number;
  status: ProgressStatus;
}

export const evaluateProjectUnlocked = (
  pathProject: PathProjectProgressRule,
  nodeByNodeId: Map<string, NodeProgressState>,
  allNodesCompleted: boolean,
  priorRequiredProjectsApproved: boolean,
  fs0RequiredProjectsApproved: boolean,
): boolean => {
  if (pathProject.stage === "FS_1" && !fs0RequiredProjectsApproved) {
    return false;
  }

  if (pathProject.nodeId) {
    const node = nodeByNodeId.get(pathProject.nodeId);
    if (!node) return false;
    if (pathProject.requireNodeAssessmentBeforeSubmit) {
      return node.status === "COMPLETED";
    }
    return node.status === "ACTIVE" || node.status === "COMPLETED";
  }

  return allNodesCompleted && priorRequiredProjectsApproved;
};

export const canNodeAdvancePastProjects = (
  nodeId: string,
  publishedPathProjects: PathProjectProgressRule[],
  statusByPathProjectId: Map<string, UserProjectStatus>,
): boolean => {
  const blocking = publishedPathProjects.filter(
    (item) => item.nodeId === nodeId && item.isProgressionRequirement,
  );
  return blocking.every((item) => statusByPathProjectId.get(item.id) === "APPROVED");
};

export const isPathProgressionComplete = (
  nodeStatuses: ProgressStatus[],
  publishedPathProjects: PathProjectProgressRule[],
  statusByPathProjectId: Map<string, UserProjectStatus>,
): boolean => {
  const allNodesCompleted = nodeStatuses.length > 0 && nodeStatuses.every((status) => status === "COMPLETED");
  if (!allNodesCompleted) return false;

  return publishedPathProjects
    .filter((item) => item.isProgressionRequirement)
    .every((item) => statusByPathProjectId.get(item.id) === "APPROVED");
};

const loadPublishedPathProjects = async (
  db: DatabaseClient,
  pathId: string,
) => {
  const rows = await db.pathProject.findMany({
    where: {
      pathId,
      project: { status: "PUBLISHED" },
    },
    orderBy: { order: "asc" },
    include: {
      project: {
        select: {
          id: true,
          slug: true,
          title: true,
          description: true,
          stage: true,
          mode: true,
          status: true,
          isAiReviewPilot: true,
          requiresGitHubActionsEvidence: true,
        },
      },
      node: {
        select: {
          id: true,
          title: true,
        },
      },
    },
  });
  return rows.map((row) => ({ ...row, stage: row.project.stage }));
};

const loadUserProjectProgress = async (
  db: DatabaseClient,
  userPathId: string,
) => {
  return db.userProjectProgress.findMany({
    where: { userPathId },
    include: {
      latestSubmission: {
        select: {
          id: true,
          version: true,
          repositoryUrl: true,
          branchName: true,
          commitSha: true,
          repoVerificationStatus: true,
          liveUrl: true,
          status: true,
          decisionNote: true,
          submittedAt: true,
          reviewedAt: true,
        },
      },
    },
  });
};

export const syncProjectProgress = async (
  tx: Prisma.TransactionClient,
  userPathId: string,
  pathId: string,
) => {
  const [pathProjects, nodeProgress, initialProgress] = await Promise.all([
    loadPublishedPathProjects(tx, pathId),
    tx.userNodeProgress.findMany({
      where: { userPathId },
      orderBy: { order: "asc" },
      select: { id: true, nodeId: true, nodeTitle: true, order: true, status: true },
    }),
    loadUserProjectProgress(tx, userPathId),
  ]);

  const nodeByNodeId = new Map(nodeProgress.map((node) => [node.nodeId, node]));
  const allNodesCompleted = nodeProgress.length > 0 && nodeProgress.every((node) => node.status === "COMPLETED");

  let existingProgress = initialProgress;
  let progressByPathProjectId = new Map(existingProgress.map((item) => [item.pathProjectId, item]));

  const initialFs0RequiredApproved = pathProjects
    .filter((item) => item.project.stage === "FS_0" && item.isProgressionRequirement)
    .every((item) => progressByPathProjectId.get(item.id)?.status === "APPROVED");

  const initialPriorRequiredByStage: Record<SupportedProjectStage, boolean> = {
    FS_0: true,
    FS_1: true,
  };
  const missingRows: Array<{
    userPathId: string;
    pathProjectId: string;
    projectId: string;
    status: UserProjectStatus;
  }> = [];

  for (const pathProject of pathProjects) {
    const projectStage = pathProject.project.stage;
    const existing = progressByPathProjectId.get(pathProject.id);
    if (existing) {
      if (pathProject.isProgressionRequirement && existing.status !== "APPROVED") {
        initialPriorRequiredByStage[projectStage] = false;
      }
      continue;
    }

    const unlocked = evaluateProjectUnlocked(
      { ...pathProject, stage: projectStage },
      nodeByNodeId,
      allNodesCompleted,
      initialPriorRequiredByStage[projectStage],
      initialFs0RequiredApproved,
    );
    missingRows.push({
      userPathId,
      pathProjectId: pathProject.id,
      projectId: pathProject.projectId,
      status: unlocked ? "NOT_SUBMITTED" : "LOCKED",
    });
    if (pathProject.isProgressionRequirement) {
      initialPriorRequiredByStage[projectStage] = false;
    }
  }

  if (missingRows.length > 0) {
    await tx.userProjectProgress.createMany({
      data: missingRows,
      skipDuplicates: true,
    });
    existingProgress = await loadUserProjectProgress(tx, userPathId);
    progressByPathProjectId = new Map(existingProgress.map((item) => [item.pathProjectId, item]));
  }

  const unlockedNodeIds: string[] = [];
  const hasActiveNode = nodeProgress.some((node) => node.status === "ACTIVE");
  if (!hasActiveNode && nodeProgress.length > 1) {
    const statusByPathProjectId = new Map(
      existingProgress.map((item) => [item.pathProjectId, item.status]),
    );
    for (let index = 0; index < nodeProgress.length - 1; index += 1) {
      const currentNode = nodeProgress[index];
      const nextNode = nodeProgress[index + 1];
      if (
        currentNode
        && nextNode
        && currentNode.status === "COMPLETED"
        && nextNode.status === "LOCKED"
        && canNodeAdvancePastProjects(currentNode.nodeId, pathProjects, statusByPathProjectId)
      ) {
        const unlockedNode = await tx.userNodeProgress.updateMany({
          where: { id: nextNode.id, status: "LOCKED" },
          data: { status: "ACTIVE" },
        });
        if (unlockedNode.count > 0) {
          nextNode.status = "ACTIVE";
          unlockedNodeIds.push(nextNode.nodeId);
        }
        break;
      }
    }
  }

  const reconciledNodeByNodeId = new Map(nodeProgress.map((node) => [node.nodeId, node]));
  const reconciledAllNodesCompleted =
    nodeProgress.length > 0 && nodeProgress.every((node) => node.status === "COMPLETED");

  const fs0RequiredApproved = pathProjects
    .filter((item) => item.project.stage === "FS_0" && item.isProgressionRequirement)
    .every((item) => progressByPathProjectId.get(item.id)?.status === "APPROVED");

  const priorRequiredByStage: Record<SupportedProjectStage, boolean> = {
    FS_0: true,
    FS_1: true,
  };
  const results: Array<{
    pathProject: typeof pathProjects[number];
    progressId: string;
    status: UserProjectStatus;
    unlocked: boolean;
    approvedAt: Date | null;
    latestSubmission: typeof existingProgress[number]["latestSubmission"];
  }> = [];

  for (const pathProject of pathProjects) {
    const existing = progressByPathProjectId.get(pathProject.id);
    if (!existing) continue;
    const projectStage = pathProject.project.stage;

    const unlocked = evaluateProjectUnlocked(
      { ...pathProject, stage: projectStage },
      reconciledNodeByNodeId,
      reconciledAllNodesCompleted,
      priorRequiredByStage[projectStage],
      fs0RequiredApproved,
    );

    let effectiveStatus: UserProjectStatus = existing.status;
    const progressId = existing.id;
    let approvedAt: Date | null = existing.approvedAt ?? null;
    const latestSubmission = existing.latestSubmission ?? null;

    if (existing.status === "LOCKED" && unlocked) {
      const updated = await tx.userProjectProgress.updateMany({
        where: { id: existing.id, status: "LOCKED" },
        data: { status: "NOT_SUBMITTED" },
      });
      if (updated.count > 0) {
        effectiveStatus = "NOT_SUBMITTED";
      } else {
        const current = await tx.userProjectProgress.findUnique({
          where: { id: existing.id },
          select: { status: true, approvedAt: true },
        });
        if (current) {
          effectiveStatus = current.status;
          approvedAt = current.approvedAt ?? approvedAt;
        }
      }
    }

    if (pathProject.isProgressionRequirement && effectiveStatus !== "APPROVED") {
      priorRequiredByStage[projectStage] = false;
    }

    results.push({
      pathProject,
      progressId,
      status: effectiveStatus,
      unlocked: effectiveStatus !== "LOCKED",
      approvedAt,
      latestSubmission,
    });
  }

  return {
    items: results,
    nodeProgress,
    allNodesCompleted: reconciledAllNodesCompleted,
    unlockedNodeIds,
  };
};

export const loadOrSyncUserPathProgress = async (
  userPathId: string,
  pathId: string,
  nodes: LearningNode[],
  db = prisma,
) => {
  const [pathProjects, nodeProgress, existingProgress] = await Promise.all([
    loadPublishedPathProjects(db, pathId),
    db.userNodeProgress.findMany({
      where: { userPathId },
      orderBy: { order: "asc" },
      select: { id: true, nodeId: true, nodeTitle: true, order: true, status: true },
    }),
    loadUserProjectProgress(db, userPathId),
  ]);

  const nodeByNodeId = new Map(nodeProgress.map((node) => [node.nodeId, node]));
  const nodesNeedSync = nodes.some((node) => {
    const existingNode = nodeByNodeId.get(node.id);
    return !existingNode || existingNode.nodeTitle !== node.title || existingNode.order !== node.order;
  });

  const progressByPathProjectId = new Map(existingProgress.map((item) => [item.pathProjectId, item]));
  const missingProjects = pathProjects.some((pathProject) => !progressByPathProjectId.has(pathProject.id));

  let needsNodeReconcile = false;
  if (!nodeProgress.some((node) => node.status === "ACTIVE") && nodeProgress.length > 1) {
    const statusByPathProjectId = new Map(
      existingProgress.map((item) => [item.pathProjectId, item.status]),
    );
    for (let index = 0; index < nodeProgress.length - 1; index += 1) {
      const currentNode = nodeProgress[index];
      const nextNode = nodeProgress[index + 1];
      if (
        currentNode
        && nextNode
        && currentNode.status === "COMPLETED"
        && nextNode.status === "LOCKED"
        && canNodeAdvancePastProjects(currentNode.nodeId, pathProjects, statusByPathProjectId)
      ) {
        needsNodeReconcile = true;
        break;
      }
    }
  }

  if (nodesNeedSync || missingProjects || needsNodeReconcile) {
    return db.$transaction(async (tx) => {
      await syncNodeProgress(tx, userPathId, nodes);
      return syncProjectProgress(tx, userPathId, pathId);
    });
  }

  const allNodesCompleted = nodeProgress.length > 0 && nodeProgress.every((node) => node.status === "COMPLETED");
  const fs0RequiredApproved = pathProjects
    .filter((item) => item.project.stage === "FS_0" && item.isProgressionRequirement)
    .every((item) => progressByPathProjectId.get(item.id)?.status === "APPROVED");
  const priorRequiredByStage: Record<SupportedProjectStage, boolean> = {
    FS_0: true,
    FS_1: true,
  };

  let needsProjectUnlock = false;
  const items = pathProjects.map((pathProject) => {
    const existing = progressByPathProjectId.get(pathProject.id)!;
    const projectStage = pathProject.project.stage;
    const unlocked = evaluateProjectUnlocked(
      { ...pathProject, stage: projectStage },
      nodeByNodeId,
      allNodesCompleted,
      priorRequiredByStage[projectStage],
      fs0RequiredApproved,
    );
    if (existing.status === "LOCKED" && unlocked) {
      needsProjectUnlock = true;
    }
    if (pathProject.isProgressionRequirement && existing.status !== "APPROVED") {
      priorRequiredByStage[projectStage] = false;
    }
    return {
      pathProject,
      progressId: existing.id,
      status: existing.status,
      unlocked: existing.status !== "LOCKED",
      approvedAt: existing.approvedAt ?? null,
      latestSubmission: existing.latestSubmission ?? null,
    };
  });

  if (needsProjectUnlock) {
    return db.$transaction(async (tx) => {
      await syncNodeProgress(tx, userPathId, nodes);
      return syncProjectProgress(tx, userPathId, pathId);
    });
  }

  return {
    items,
    nodeProgress,
    allNodesCompleted,
    unlockedNodeIds: [] as string[],
  };
};

const isSyncedPathCompleted = (
  synced: Awaited<ReturnType<typeof syncProjectProgress>>,
): boolean => {
  const statusMap = new Map(synced.items.map((item) => [item.pathProject.id, item.status]));
  return isPathProgressionComplete(
    synced.nodeProgress.map((node) => node.status),
    synced.items.map((item) => item.pathProject),
    statusMap,
  );
};

export const checkUserPathCompleted = async (
  tx: Prisma.TransactionClient,
  userPathId: string,
  pathId: string,
): Promise<boolean> => {
  const [nodes, pathProjects, progress] = await Promise.all([
    tx.userNodeProgress.findMany({ where: { userPathId }, select: { status: true } }),
    loadPublishedPathProjects(tx, pathId),
    tx.userProjectProgress.findMany({ where: { userPathId }, select: { pathProjectId: true, status: true } }),
  ]);
  const statusMap = new Map(progress.map((item) => [item.pathProjectId, item.status]));
  return isPathProgressionComplete(
    nodes.map((node) => node.status),
    pathProjects,
    statusMap,
  );
};

export const advanceProgressionAfterNodeMastery = async (
  tx: Prisma.TransactionClient,
  userPathId: string,
  pathId: string,
  nodeProgress: { id: string; nodeId: string; order: number },
) => {
  const synced = await syncProjectProgress(tx, userPathId, pathId);
  const statusMap = new Map(synced.items.map((item) => [item.pathProject.id, item.status]));
  const canAdvance = canNodeAdvancePastProjects(
    nodeProgress.nodeId,
    synced.items.map((item) => item.pathProject),
    statusMap,
  );

  const unlockedNextNodeId = synced.unlockedNodeIds[0] ?? null;
  const isPathCompleted = isSyncedPathCompleted(synced);
  return { canAdvance, unlockedNextNodeId, isPathCompleted };
};

export const advanceProgressionAfterProjectApproval = async (
  tx: Prisma.TransactionClient,
  userPathId: string,
  pathId: string,
  pathProject: { id: string; nodeId: string | null; isProgressionRequirement: boolean },
) => {
  let completedNode: { id: string; nodeId: string; nodeTitle: string; order: number } | null = null;

  if (pathProject.nodeId) {
    const nodeProgress = await tx.userNodeProgress.findUnique({
      where: { userPathId_nodeId: { userPathId, nodeId: pathProject.nodeId } },
    });

    if (nodeProgress && nodeProgress.status === "ACTIVE") {
      const publishedAssessments = await tx.resourceAssessment.count({
        where: { nodeId: pathProject.nodeId, status: "PUBLISHED" },
      });
      if (publishedAssessments === 0) {
        const updatedNode = await tx.userNodeProgress.update({
          where: { id: nodeProgress.id },
          data: { status: "COMPLETED", completedAt: new Date() },
        });
        completedNode = {
          id: updatedNode.id,
          nodeId: updatedNode.nodeId,
          nodeTitle: updatedNode.nodeTitle,
          order: updatedNode.order,
        };
      }
    }
  }

  const synced = await syncProjectProgress(tx, userPathId, pathId);
  const unlockedNextNodeId = synced.unlockedNodeIds[0] ?? null;
  const isPathCompleted = isSyncedPathCompleted(synced);

  return {
    completedNode,
    unlockedNextNodeId,
    isPathCompleted,
  };
};
