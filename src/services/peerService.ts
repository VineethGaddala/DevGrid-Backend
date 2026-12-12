import { Prisma } from "../generated/prisma/client";
import { DatabaseClient } from "../lib/prisma";
import type { PeerProfile, RolePeerUser } from "../types/peer";
import { createNotificationWithOutbox } from "./notificationService";

export type { RolePeerUser } from "../types/peer";

export class PeerUnavailableError extends Error {}

export const calculateProgress = (
  technologies: Array<{ status: string; isProgressionRequirement?: boolean }>,
) => {
  const required = technologies.filter((technology) => technology.isProgressionRequirement !== false);
  const total = required.length;
  const completed = required.filter((technology) => technology.status === "COMPLETED").length;
  return {
    completed,
    total,
    percentage: total ? Math.round((completed / total) * 100) : 0,
  };
};

export const rankLeaderboardRows = <T extends { percentage: number; displayName: string }>(rows: T[]) => {
  const sortedRows = [...rows].sort(
    (left, right) => right.percentage - left.percentage || left.displayName.localeCompare(right.displayName),
  );
  let previousPercentage: number | null = null;
  let rank = 0;
  return sortedRows.map((row) => {
    if (row.percentage !== previousPercentage) rank += 1;
    previousPercentage = row.percentage;
    return { ...row, rank };
  });
};

export const presentPeerUser = (user: { id: string; studentProfile: PeerProfile }) => {
  const username = user.studentProfile?.username?.trim();
  const fullName = [user.studentProfile?.firstName, user.studentProfile?.lastName]
    .filter(Boolean)
    .join(" ")
    .trim();

  return {
    id: user.id,
    displayName: username || fullName || "DevGrid Learner",
    avatarUrl: user.studentProfile?.avatarUrl ?? null,
  };
};

const completedPath = (userPath: RolePeerUser["userPaths"][number]) => {
  const requiredNodes = userPath.nodes.filter((node) => node.isProgressionRequirement !== false);
  const progress = calculateProgress(requiredNodes);
  if (!progress.total || progress.completed !== progress.total) return null;

  const requiredProjectNodeIds = userPath.path.requiredProjectNodeIds ?? [];
  const projectProgress = userPath.projectProgress ?? [];
  for (const requiredNodeId of requiredProjectNodeIds) {
    const entry = projectProgress.find((item) => item.nodeId === requiredNodeId);
    if (!entry || entry.status !== "APPROVED") return null;
  }

  const nodeDates = requiredNodes
    .map((technology) => technology.completedAt)
    .filter((date): date is Date => Boolean(date));
  const projectDates = projectProgress
    .filter((item) => requiredProjectNodeIds.includes(item.nodeId))
    .map((item) => item.approvedAt)
    .filter((date): date is Date => Boolean(date));
  const completionDates = [...nodeDates, ...projectDates];
  const completedAt = completionDates.length
    ? new Date(Math.max(...completionDates.map((date) => date.getTime())))
    : null;
  return {
    pathId: userPath.path.id,
    pathTitle: userPath.path.title,
    completedAt,
  };
};

export const classifyRoleUsers = (users: RolePeerUser[]) => {
  const learners: Array<ReturnType<typeof presentPeerUser> & {
    pathId: string;
    pathTitle: string;
    completed: number;
    total: number;
    percentage: number;
  }> = [];
  const alumni: Array<ReturnType<typeof presentPeerUser> & {
    alumniSince: Date | null;
    completedPaths: Array<{ pathId: string; pathTitle: string; completedAt: Date | null }>;
  }> = [];

  for (const user of users) {
    const completedPaths = user.userPaths
      .map(completedPath)
      .filter((path): path is NonNullable<typeof path> => Boolean(path))
      .sort((left, right) => (right.completedAt?.getTime() ?? 0) - (left.completedAt?.getTime() ?? 0));

    if (completedPaths.length) {
      const datedCompletions = completedPaths
        .map((path) => path.completedAt)
        .filter((date): date is Date => Boolean(date));
      alumni.push({
        ...presentPeerUser(user),
        alumniSince: datedCompletions.length
          ? new Date(Math.min(...datedCompletions.map((date) => date.getTime())))
          : null,
        completedPaths,
      });
      continue;
    }

    const activePath = user.userPaths.find((userPath) => userPath.isActive);
    if (!activePath) continue;
    learners.push({
      ...presentPeerUser(user),
      pathId: activePath.path.id,
      pathTitle: activePath.path.title,
      ...calculateProgress(activePath.nodes),
    });
  }

  const rankedLearners = rankLeaderboardRows(learners);
  const sortedAlumni = alumni.sort(
    (left, right) =>
      (right.alumniSince?.getTime() ?? 0) - (left.alumniSince?.getTime() ?? 0)
      || left.displayName.localeCompare(right.displayName),
  );
  return { learners: rankedLearners, alumni: sortedAlumni };
};

const peerContextSelect = {
  userId: true,
  pathId: true,
  user: { select: { role: true, isActive: true } },
  path: {
    select: {
      title: true,
      role: { select: { id: true, title: true } },
    },
  },
} as const;

const validatePeerPathContext = (
  userPath: {
    userId: string;
    pathId: string;
    user: { role: string; isActive: boolean };
    path: { title: string; role: { id: string; title: string } };
  } | null,
) => {
  if (!userPath) throw new PeerUnavailableError("Choose a learning path before joining peers.");
  if (!userPath.user.isActive || userPath.user.role !== "STUDENT") {
    throw new PeerUnavailableError("Peer communities are available only to students.");
  }
  return { activePath: userPath, role: userPath.path.role };
};

export const getPeerContext = async (db: DatabaseClient, userId: string) => {
  const activePath = await db.userPath.findFirst({
    where: { userId, isActive: true },
    select: peerContextSelect,
  });

  return validatePeerPathContext(activePath);
};

export const getPeerContextByUserPathId = async (db: DatabaseClient, userPathId: string) => {
  const userPath = await db.userPath.findUnique({
    where: { id: userPathId },
    select: peerContextSelect,
  });

  return validatePeerPathContext(userPath);
};

export const getRolePeerData = async (db: DatabaseClient, roleId: string) => {
  const users = await db.user.findMany({
    where: {
      role: "STUDENT",
      isActive: true,
      userPaths: { some: { path: { roleId } } },
    },
    select: {
      id: true,
      studentProfile: {
        select: {
          username: true,
          firstName: true,
          lastName: true,
          avatarUrl: true,
        },
      },
      userPaths: {
        where: { path: { roleId } },
        select: {
          isActive: true,
          path: {
            select: {
              id: true,
              title: true,
              pathNodes: {
                where: {
                  isProgressionRequirement: true,
                  node: {
                    nodeType: "PROJECT",
                    project: { status: "PUBLISHED" },
                  },
                },
                select: { nodeId: true },
              },
            },
          },
          nodes: {
            select: {
              nodeId: true,
              status: true,
              completedAt: true,
              isProgressionRequirement: true,
            },
          },
          projectProgress: { select: { nodeId: true, status: true, approvedAt: true } },
        },
      },
    },
  });

  const normalizedUsers: RolePeerUser[] = users.map((user) => ({
    ...user,
    userPaths: user.userPaths.map((userPath) => ({
      isActive: userPath.isActive,
      path: {
        id: userPath.path.id,
        title: userPath.path.title,
        requiredProjectNodeIds: userPath.path.pathNodes.map((link) => link.nodeId),
      },
      nodes: userPath.nodes,
      projectProgress: userPath.projectProgress,
    })),
  }));

  return classifyRoleUsers(normalizedUsers);
};

export const recordProgressPeerEffects = async (
  tx: Prisma.TransactionClient,
  context: Awaited<ReturnType<typeof getPeerContext>>,
  technologyProgressId: string,
  technologyName: string,
  completedBefore: number,
  total: number,
) => {
  const percentAfter = total ? Math.round(((completedBefore + 1) / total) * 100) : 0;
  const activity = await tx.competitionActivity.create({
    data: {
      roleId: context.role.id,
      actorId: context.activePath.userId,
      type: "MILESTONE_REACHED",
      technologyName,
      percentAfter,
      dedupeKey: `technology-progress:${technologyProgressId}:completed`,
    },
    select: { id: true },
  });

  const actor = await tx.user.findUniqueOrThrow({
    where: { id: context.activePath.userId },
    select: {
      id: true,
      studentProfile: {
        select: { username: true, firstName: true, lastName: true, avatarUrl: true },
      },
    },
  });
  const actorName = presentPeerUser(actor).displayName;
  // --- web push notifications are disabled for self-contained peer communities, so we don't send a notification to the learner themselves
  // const learnerNotification = await createNotificationWithOutbox(tx, {
  //   userId: context.activePath.userId,
  //   type: "MILESTONE",
  //   title: `Congratulations! You have completed ${technologyName}.`,
  //   body: `You reached a new technology milestone in ${context.activePath.path.title}.`,
  //   targetUrl: "/peers",
  //   data: { activityId: activity.id, technologyName, percentAfter, isPersonal: true },
  // });
  const peerPaths = await tx.userPath.findMany({
    where: {
      isActive: true,
      userId: { not: context.activePath.userId },
      path: { roleId: context.role.id },
      user: { role: "STUDENT", isActive: true },
    },
    distinct: ["userId"],
    select: { userId: true },
  });

  const peerNotifications: Array<{ userId: string; notificationId: string }> = [];
  for (const peer of peerPaths) {
    const notification = await createNotificationWithOutbox(tx, {
      userId: peer.userId,
      type: "MILESTONE",
      title: `${actorName} completed ${technologyName}`,
      body: `A learner in your community has completed a milestone in ${context.activePath.path.title}.`,
      targetUrl: "/peers",
      data: { activityId: activity.id, technologyName, percentAfter },
    });
    peerNotifications.push({ userId: peer.userId, notificationId: notification.id });
  }

  return {
    activity,
    percentAfter,
    milestone: technologyName,
    becameAlumni: percentAfter === 100,
    // learnerNotificationId: learnerNotification.id,
    peerNotifications,
  };
};
