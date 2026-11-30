import { Prisma, ProgressStatus, UserProjectStatus } from "../generated/prisma/client";
import type { SupportedProjectStage } from "../types/project";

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
  tx: Prisma.TransactionClient,
  pathId: string,
) => {
  return tx.pathProject.findMany({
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
};

export const syncProjectProgress = async (
  tx: Prisma.TransactionClient,
  userPathId: string,
  pathId: string,
) => {
  const [pathProjects, nodeProgress, existingProgress] = await Promise.all([
    loadPublishedPathProjects(tx, pathId),
    tx.userNodeProgress.findMany({
      where: { userPathId },
      orderBy: { order: "asc" },
      select: { id: true, nodeId: true, nodeTitle: true, order: true, status: true },
    }),
    tx.userProjectProgress.findMany({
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
    }),
  ]);

  const nodeByNodeId = new Map(nodeProgress.map((node) => [node.nodeId, node]));
  const allNodesCompleted = nodeProgress.length > 0 && nodeProgress.every((node) => node.status === "COMPLETED");
  const progressByPathProjectId = new Map(existingProgress.map((item) => [item.pathProjectId, item]));

  const fs0RequiredApproved = pathProjects
    .filter((item) => item.stage === "FS_0" && item.isProgressionRequirement)
    .every((item) => progressByPathProjectId.get(item.id)?.status === "APPROVED");

  let priorRequiredApproved = true;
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
    const unlocked = evaluateProjectUnlocked(
      pathProject,
      nodeByNodeId,
      allNodesCompleted,
      priorRequiredApproved,
      fs0RequiredApproved,
    );

    let effectiveStatus: UserProjectStatus;
    let progressId: string;
    let approvedAt: Date | null = existing?.approvedAt ?? null;
    const latestSubmission = existing?.latestSubmission ?? null;

    if (!existing) {
      effectiveStatus = unlocked ? "NOT_SUBMITTED" : "LOCKED";
      const created = await tx.userProjectProgress.create({
        data: {
          userPathId,
          pathProjectId: pathProject.id,
          projectId: pathProject.projectId,
          status: effectiveStatus,
        },
        select: { id: true },
      });
      progressId = created.id;
    } else if (existing.status === "LOCKED" && unlocked) {
      effectiveStatus = "NOT_SUBMITTED";
      await tx.userProjectProgress.update({
        where: { id: existing.id },
        data: { status: "NOT_SUBMITTED" },
      });
      progressId = existing.id;
    } else {
      effectiveStatus = existing.status;
      progressId = existing.id;
    }

    if (pathProject.isProgressionRequirement && effectiveStatus !== "APPROVED") {
      priorRequiredApproved = false;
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
    allNodesCompleted,
  };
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
  const syncedBeforeUnlock = await syncProjectProgress(tx, userPathId, pathId);
  const statusMap = new Map(syncedBeforeUnlock.items.map((item) => [item.pathProject.id, item.status]));
  const canAdvance = canNodeAdvancePastProjects(
    nodeProgress.nodeId,
    syncedBeforeUnlock.items.map((item) => item.pathProject),
    statusMap,
  );

  let unlockedNextNodeId: string | null = null;
  if (canAdvance) {
    const nextNode = await tx.userNodeProgress.findFirst({
      where: {
        userPathId,
        order: { gt: nodeProgress.order },
      },
      orderBy: { order: "asc" },
    });
    if (nextNode?.status === "LOCKED") {
      await tx.userNodeProgress.update({
        where: { id: nextNode.id },
        data: { status: "ACTIVE" },
      });
      unlockedNextNodeId = nextNode.nodeId;
      await syncProjectProgress(tx, userPathId, pathId);
    }
  }

  const isPathCompleted = await checkUserPathCompleted(tx, userPathId, pathId);
  return { canAdvance, unlockedNextNodeId, isPathCompleted };
};

export const advanceProgressionAfterProjectApproval = async (
  tx: Prisma.TransactionClient,
  userPathId: string,
  pathId: string,
  pathProject: { id: string; nodeId: string | null; isProgressionRequirement: boolean },
) => {
  let completedNode: { id: string; nodeId: string; nodeTitle: string; order: number } | null = null;
  let unlockedNextNodeId: string | null = null;

  if (pathProject.nodeId) {
    let nodeProgress = await tx.userNodeProgress.findUnique({
      where: { userPathId_nodeId: { userPathId, nodeId: pathProject.nodeId } },
    });

    if (nodeProgress && nodeProgress.status === "ACTIVE") {
      const publishedAssessments = await tx.resourceAssessment.count({
        where: { nodeId: pathProject.nodeId, status: "PUBLISHED" },
      });
      if (publishedAssessments === 0) {
        nodeProgress = await tx.userNodeProgress.update({
          where: { id: nodeProgress.id },
          data: { status: "COMPLETED", completedAt: new Date() },
        });
        completedNode = {
          id: nodeProgress.id,
          nodeId: nodeProgress.nodeId,
          nodeTitle: nodeProgress.nodeTitle,
          order: nodeProgress.order,
        };
      }
    }

    if (nodeProgress && nodeProgress.status === "COMPLETED") {
      const synced = await syncProjectProgress(tx, userPathId, pathId);
      const statusMap = new Map(synced.items.map((item) => [item.pathProject.id, item.status]));
      const canAdvance = canNodeAdvancePastProjects(
        pathProject.nodeId,
        synced.items.map((item) => item.pathProject),
        statusMap,
      );
      if (canAdvance) {
        const nextNode = await tx.userNodeProgress.findFirst({
          where: {
            userPathId,
            order: { gt: nodeProgress.order },
          },
          orderBy: { order: "asc" },
        });
        if (nextNode?.status === "LOCKED") {
          await tx.userNodeProgress.update({
            where: { id: nextNode.id },
            data: { status: "ACTIVE" },
          });
          unlockedNextNodeId = nextNode.nodeId;
        }
      }
    }
  }

  await syncProjectProgress(tx, userPathId, pathId);
  const isPathCompleted = await checkUserPathCompleted(tx, userPathId, pathId);

  return {
    completedNode,
    unlockedNextNodeId,
    isPathCompleted,
  };
};
