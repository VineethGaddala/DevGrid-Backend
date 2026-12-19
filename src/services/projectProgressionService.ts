import { Prisma, ProgressStatus, UserProjectStatus } from "../generated/prisma/client";
import { prisma, type DatabaseClient } from "../lib/prisma";
import type { LearningNode } from "../types/learningPath";
import type { SupportedProjectStage } from "../types/project";
import { syncNodeProgress } from "./nodeProgressService";

export interface PathProjectNodeRule {
  nodeId: string;
  projectId: string;
  order: number;
  stage: SupportedProjectStage;
  isProgressionRequirement: boolean;
}

export interface UnifiedPathNodeRule {
  nodeId: string;
  nodeType: "LESSON" | "PROJECT";
  order: number;
  isProgressionRequirement: boolean;
  projectId: string | null;
  stage: SupportedProjectStage | null;
}

export interface NodeProgressState {
  id: string;
  nodeId: string;
  nodeTitle: string;
  order: number;
  isProgressionRequirement: boolean;
  status: ProgressStatus;
}

export const isPathProgressionComplete = (
  nodes: Array<{
    nodeType: "LESSON" | "PROJECT";
    nodeStatus: ProgressStatus;
    isProgressionRequirement: boolean;
    projectStatus?: UserProjectStatus | undefined;
  }>,
): boolean => {
  const lessonNodes = nodes.filter((node) => node.nodeType === "LESSON");
  if (lessonNodes.length === 0) return false;
  if (!lessonNodes.every((node) => node.nodeStatus === "COMPLETED")) return false;

  return nodes
    .filter((node) => node.nodeType === "PROJECT" && node.isProgressionRequirement)
    .every((node) => node.projectStatus === "APPROVED" || node.nodeStatus === "COMPLETED");
};

export const computeSequenceUnlockStates = (
  orderedNodes: UnifiedPathNodeRule[],
  nodeStatusByNodeId: Map<string, ProgressStatus>,
  projectStatusByNodeId: Map<string, UserProjectStatus>,
) => {
  const shouldUnlockNodeIds = new Set<string>();
  const shouldUnlockProjectNodeIds = new Set<string>();
  let blockedByRequired = false;
  let fs0RequiredApproved = true;

  for (const node of orderedNodes) {
    if (blockedByRequired) break;

    if (node.nodeType === "LESSON") {
      const currentStatus = nodeStatusByNodeId.get(node.nodeId) ?? "LOCKED";
      if (currentStatus === "LOCKED") {
        shouldUnlockNodeIds.add(node.nodeId);
      }
      if (currentStatus !== "COMPLETED") {
        blockedByRequired = true;
      }
      continue;
    }

    // PROJECT node
    if (node.stage === "FS_1" && !fs0RequiredApproved) {
      blockedByRequired = true;
      continue;
    }

    const currentProjectStatus = projectStatusByNodeId.get(node.nodeId) ?? "LOCKED";
    const currentNodeStatus = nodeStatusByNodeId.get(node.nodeId) ?? "LOCKED";

    if (currentProjectStatus === "LOCKED") {
      shouldUnlockProjectNodeIds.add(node.nodeId);
    }
    if (currentNodeStatus === "LOCKED" && currentProjectStatus !== "APPROVED") {
      shouldUnlockNodeIds.add(node.nodeId);
    }

    const isApproved = currentProjectStatus === "APPROVED";
    if (node.isProgressionRequirement && !isApproved) {
      blockedByRequired = true;
      if (node.stage === "FS_0") {
        fs0RequiredApproved = false;
      }
    }
  }

  return { shouldUnlockNodeIds, shouldUnlockProjectNodeIds };
};

const loadPathSequence = async (db: DatabaseClient, pathId: string) => {
  const rows = await db.pathNode.findMany({
    where: { pathId },
    orderBy: { order: "asc" },
    include: {
      node: {
        select: {
          id: true,
          title: true,
          nodeType: true,
          projectId: true,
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
              requiresAutomatedTests: true,
              requiresGitHubActionsEvidence: true,
            },
          },
        },
      },
    },
  });

  // Include all LESSON nodes and all PUBLISHED PROJECT nodes in unified order.
  return rows.filter(
    (row) => row.node.nodeType === "LESSON" || (row.node.nodeType === "PROJECT" && row.node.project?.status === "PUBLISHED"),
  );
};

const loadUserProjectProgress = async (db: DatabaseClient, userPathId: string) => {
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

const toUnifiedRules = (
  sequence: Awaited<ReturnType<typeof loadPathSequence>>,
): UnifiedPathNodeRule[] =>
  sequence.map((row) => ({
    nodeId: row.nodeId,
    nodeType: row.node.nodeType,
    order: row.order,
    isProgressionRequirement: row.node.nodeType === "PROJECT" ? row.isProgressionRequirement : true,
    projectId: row.node.project?.id ?? row.node.projectId ?? null,
    stage: (row.node.project?.stage as SupportedProjectStage | undefined) ?? null,
  }));

export const syncProjectProgress = async (
  tx: Prisma.TransactionClient,
  userPathId: string,
  pathId: string,
) => {
  const [sequence, nodeProgress, initialProjectProgress] = await Promise.all([
    loadPathSequence(tx, pathId),
    tx.userNodeProgress.findMany({
      where: { userPathId },
      orderBy: { order: "asc" },
      select: {
        id: true,
        nodeId: true,
        nodeTitle: true,
        order: true,
        isProgressionRequirement: true,
        status: true,
      },
    }),
    loadUserProjectProgress(tx, userPathId),
  ]);

  const projectRows = sequence.filter((row) => row.node.nodeType === "PROJECT" && row.node.project);
  let existingProjectProgress = initialProjectProgress;
  let progressByNodeId = new Map(existingProjectProgress.map((item) => [item.nodeId, item]));
  const nodeProgressByNodeId = new Map(nodeProgress.map((node) => [node.nodeId, node]));

  const missingProjectRows: Array<{
    userPathId: string;
    nodeId: string;
    projectId: string;
    status: UserProjectStatus;
  }> = [];

  for (const row of projectRows) {
    if (progressByNodeId.has(row.nodeId) || !row.node.project) continue;
    missingProjectRows.push({
      userPathId,
      nodeId: row.nodeId,
      projectId: row.node.project.id,
      status: "LOCKED",
    });
  }

  if (missingProjectRows.length > 0) {
    await tx.userProjectProgress.createMany({
      data: missingProjectRows,
      skipDuplicates: true,
    });
    existingProjectProgress = await loadUserProjectProgress(tx, userPathId);
    progressByNodeId = new Map(existingProjectProgress.map((item) => [item.nodeId, item]));
  }

  // Reconcile node statuses if any UserProjectProgress is already APPROVED
  for (const row of projectRows) {
    const projectProg = progressByNodeId.get(row.nodeId);
    const nodeProg = nodeProgressByNodeId.get(row.nodeId);
    if (projectProg?.status === "APPROVED" && nodeProg && nodeProg.status !== "COMPLETED") {
      await tx.userNodeProgress.updateMany({
        where: { id: nodeProg.id, status: { not: "COMPLETED" } },
        data: { status: "COMPLETED", completedAt: projectProg.approvedAt ?? new Date() },
      });
      nodeProg.status = "COMPLETED";
    }
  }

  const nodeStatusMap = new Map(nodeProgress.map((node) => [node.nodeId, node.status]));
  const projectStatusMap = new Map(existingProjectProgress.map((item) => [item.nodeId, item.status]));
  const unifiedRules = toUnifiedRules(sequence);
  const { shouldUnlockNodeIds, shouldUnlockProjectNodeIds } = computeSequenceUnlockStates(
    unifiedRules,
    nodeStatusMap,
    projectStatusMap,
  );

  const unlockedNodeIds: string[] = [];
  for (const nodeId of shouldUnlockNodeIds) {
    const nodeProg = nodeProgressByNodeId.get(nodeId);
    if (!nodeProg || nodeProg.status !== "LOCKED") continue;
    const updated = await tx.userNodeProgress.updateMany({
      where: { id: nodeProg.id, status: "LOCKED" },
      data: { status: "ACTIVE" },
    });
    if (updated.count > 0) {
      nodeProg.status = "ACTIVE";
      unlockedNodeIds.push(nodeId);
    }
  }

  for (const nodeId of shouldUnlockProjectNodeIds) {
    const projectProg = progressByNodeId.get(nodeId);
    if (!projectProg || projectProg.status !== "LOCKED") continue;
    const updated = await tx.userProjectProgress.updateMany({
      where: { id: projectProg.id, status: "LOCKED" },
      data: { status: "NOT_SUBMITTED", unlockedAt: new Date() },
    });
    if (updated.count > 0) {
      projectProg.status = "NOT_SUBMITTED";
    } else {
      const current = await tx.userProjectProgress.findUnique({
        where: { id: projectProg.id },
        select: { status: true, approvedAt: true },
      });
      if (current) {
        projectProg.status = current.status;
        projectProg.approvedAt = current.approvedAt ?? projectProg.approvedAt;
      }
    }
  }

  const results = projectRows.flatMap((row) => {
    const existing = progressByNodeId.get(row.nodeId);
    if (!existing || !row.node.project) return [];
    return [{
      nodeId: row.nodeId,
      order: row.order,
      isProgressionRequirement: row.isProgressionRequirement,
      project: row.node.project,
      progressId: existing.id,
      status: existing.status,
      unlocked: existing.status !== "LOCKED",
      approvedAt: existing.approvedAt ?? null,
      latestSubmission: existing.latestSubmission ?? null,
    }];
  });

  const allLessonNodesCompleted =
    sequence.some((row) => row.node.nodeType === "LESSON")
    && sequence
      .filter((row) => row.node.nodeType === "LESSON")
      .every((row) => nodeProgressByNodeId.get(row.nodeId)?.status === "COMPLETED");

  return {
    items: results,
    sequence,
    nodeProgress,
    allNodesCompleted: allLessonNodesCompleted,
    unlockedNodeIds,
  };
};

export const loadOrSyncUserPathProgress = async (
  userPathId: string,
  pathId: string,
  nodes: LearningNode[],
  db = prisma,
) => {
  const [sequence, nodeProgress, existingProjectProgress] = await Promise.all([
    loadPathSequence(db, pathId),
    db.userNodeProgress.findMany({
      where: { userPathId },
      orderBy: { order: "asc" },
      select: {
        id: true,
        nodeId: true,
        nodeTitle: true,
        order: true,
        isProgressionRequirement: true,
        status: true,
      },
    }),
    loadUserProjectProgress(db, userPathId),
  ]);

  const nodeByNodeId = new Map(nodeProgress.map((node) => [node.nodeId, node]));
  const nodesNeedSync = nodes.some((node) => {
    const existingNode = nodeByNodeId.get(node.id);
    const expectedReq = node.nodeType === "PROJECT" ? node.isProgressionRequirement !== false : true;
    return (
      !existingNode
      || existingNode.nodeTitle !== node.title
      || existingNode.order !== node.order
      || existingNode.isProgressionRequirement !== expectedReq
    );
  });

  const projectRows = sequence.filter((row) => row.node.nodeType === "PROJECT" && row.node.project);
  const progressByNodeId = new Map(existingProjectProgress.map((item) => [item.nodeId, item]));
  const missingProjects = projectRows.some((row) => !progressByNodeId.has(row.nodeId));

  const nodeStatusMap = new Map(nodeProgress.map((node) => [node.nodeId, node.status]));
  const projectStatusMap = new Map(existingProjectProgress.map((item) => [item.nodeId, item.status]));
  const { shouldUnlockNodeIds, shouldUnlockProjectNodeIds } = computeSequenceUnlockStates(
    toUnifiedRules(sequence),
    nodeStatusMap,
    projectStatusMap,
  );
  const needsApprovedNodeSync = projectRows.some((row) => {
    const projectProg = progressByNodeId.get(row.nodeId);
    const nodeProg = nodeByNodeId.get(row.nodeId);
    return projectProg?.status === "APPROVED" && nodeProg && nodeProg.status !== "COMPLETED";
  });

  if (
    nodesNeedSync
    || missingProjects
    || needsApprovedNodeSync
    || shouldUnlockNodeIds.size > 0
    || shouldUnlockProjectNodeIds.size > 0
  ) {
    return db.$transaction(async (tx) => {
      await syncNodeProgress(tx, userPathId, nodes);
      return syncProjectProgress(tx, userPathId, pathId);
    });
  }

  const items = projectRows.flatMap((row) => {
    const existing = progressByNodeId.get(row.nodeId);
    if (!existing || !row.node.project) return [];
    return [{
      nodeId: row.nodeId,
      order: row.order,
      isProgressionRequirement: row.isProgressionRequirement,
      project: row.node.project,
      progressId: existing.id,
      status: existing.status,
      unlocked: existing.status !== "LOCKED",
      approvedAt: existing.approvedAt ?? null,
      latestSubmission: existing.latestSubmission ?? null,
    }];
  });

  const allLessonNodesCompleted =
    sequence.some((row) => row.node.nodeType === "LESSON")
    && sequence
      .filter((row) => row.node.nodeType === "LESSON")
      .every((row) => nodeByNodeId.get(row.nodeId)?.status === "COMPLETED");

  return {
    items,
    sequence,
    nodeProgress,
    allNodesCompleted: allLessonNodesCompleted,
    unlockedNodeIds: [] as string[],
  };
};

const isSyncedPathCompleted = (
  synced: Awaited<ReturnType<typeof syncProjectProgress>>,
): boolean => {
  const nodeStatusByNodeId = new Map(synced.nodeProgress.map((node) => [node.nodeId, node.status]));
  const projectStatusByNodeId = new Map(synced.items.map((item) => [item.nodeId, item.status]));

  return isPathProgressionComplete(
    synced.sequence.map((row) => ({
      nodeType: row.node.nodeType,
      nodeStatus: nodeStatusByNodeId.get(row.nodeId) ?? "LOCKED",
      isProgressionRequirement: row.node.nodeType === "PROJECT" ? row.isProgressionRequirement : true,
      projectStatus: projectStatusByNodeId.get(row.nodeId),
    })),
  );
};

export const checkUserPathCompleted = async (
  tx: Prisma.TransactionClient,
  userPathId: string,
  pathId: string,
): Promise<boolean> => {
  const [sequence, nodes, projectProgress] = await Promise.all([
    loadPathSequence(tx, pathId),
    tx.userNodeProgress.findMany({ where: { userPathId }, select: { nodeId: true, status: true } }),
    tx.userProjectProgress.findMany({ where: { userPathId }, select: { nodeId: true, status: true } }),
  ]);
  const nodeStatusByNodeId = new Map(nodes.map((node) => [node.nodeId, node.status]));
  const projectStatusByNodeId = new Map(projectProgress.map((item) => [item.nodeId, item.status]));

  return isPathProgressionComplete(
    sequence.map((row) => ({
      nodeType: row.node.nodeType,
      nodeStatus: nodeStatusByNodeId.get(row.nodeId) ?? "LOCKED",
      isProgressionRequirement: row.node.nodeType === "PROJECT" ? row.isProgressionRequirement : true,
      projectStatus: projectStatusByNodeId.get(row.nodeId),
    })),
  );
};

export const advanceProgressionAfterNodeMastery = async (
  tx: Prisma.TransactionClient,
  userPathId: string,
  pathId: string,
  _nodeProgress: { id: string; nodeId: string; order: number },
) => {
  const synced = await syncProjectProgress(tx, userPathId, pathId);
  const unlockedNextNodeId = synced.unlockedNodeIds[0] ?? null;
  const isPathCompleted = isSyncedPathCompleted(synced);
  return {
    canAdvance: synced.unlockedNodeIds.length > 0 || isPathCompleted,
    unlockedNextNodeId,
    isPathCompleted,
  };
};

export const advanceProgressionAfterProjectApproval = async (
  tx: Prisma.TransactionClient,
  userPathId: string,
  pathId: string,
  nodeId: string,
) => {
  let completedNode: {
    id: string;
    nodeId: string;
    nodeTitle: string;
    order: number;
    isProgressionRequirement: boolean;
  } | null = null;

  const nodeProgress = await tx.userNodeProgress.findUnique({
    where: { userPathId_nodeId: { userPathId, nodeId } },
  });

  if (nodeProgress && nodeProgress.status !== "COMPLETED") {
    const updatedNode = await tx.userNodeProgress.update({
      where: { id: nodeProgress.id },
      data: { status: "COMPLETED", completedAt: new Date() },
    });
    completedNode = {
      id: updatedNode.id,
      nodeId: updatedNode.nodeId,
      nodeTitle: updatedNode.nodeTitle,
      order: updatedNode.order,
      isProgressionRequirement: updatedNode.isProgressionRequirement,
    };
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
