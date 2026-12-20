import { Request, Response } from "express";
import { CheerTemplate, Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/prisma";
import {
  getPeerContext,
  getRolePeerData,
  PeerUnavailableError,
  presentPeerUser,
} from "../services/peerService";
import { createNotificationWithOutbox } from "../services/notificationService";
import { triggerOutboxProcessing } from "../services/outboxRunner";
import { addPeerStream, broadcastToRole, broadcastToUser } from "../services/sseHub";

const requireUserId = (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) res.status(401).json({ message: "User not authenticated." });
  return userId;
};

const handlePeerError = (error: unknown, res: Response, fallback: string) => {
  if (error instanceof PeerUnavailableError) return res.status(404).json({ message: error.message });
  console.error(fallback, error);
  return res.status(500).json({ message: fallback });
};

const pagination = (req: Request) => {
  const requestedPage = Number(req.query.page ?? 1);
  const requestedLimit = Number(req.query.limit ?? 50);
  return {
    page: Number.isFinite(requestedPage) ? Math.max(1, Math.trunc(requestedPage)) : 1,
    limit: Number.isFinite(requestedLimit) ? Math.min(100, Math.max(1, Math.trunc(requestedLimit))) : 50,
  };
};

const paginate = <T>(items: T[], page: number, limit: number) => ({
  items: items.slice((page - 1) * limit, page * limit),
  pagination: {
    page,
    limit,
    total: items.length,
    totalPages: Math.ceil(items.length / limit),
  },
});

export const getPeerMe = async (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;

  try {
    const context = await getPeerContext(prisma, userId);
    const peers = await getRolePeerData(prisma, context.role.id);
    const standing = peers.learners.find((row) => row.id === userId) ?? null;
    const alumnus = peers.alumni.find((row) => row.id === userId) ?? null;
    return res.json({
      community: { roleId: context.role.id, roleTitle: context.role.title },
      viewer: {
        status: alumnus ? "ALUMNI" : "LEARNER",
        standing,
        alumnus,
      },
      counts: { learners: peers.learners.length, alumni: peers.alumni.length },
    });
  } catch (error) {
    return handlePeerError(error, res, "Could not load your peer community.");
  }
};

export const getLeaderboard = async (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  const { page, limit } = pagination(req);

  try {
    const context = await getPeerContext(prisma, userId);
    const peers = await getRolePeerData(prisma, context.role.id);
    return res.json({
      ...paginate(peers.learners, page, limit),
      myStanding: peers.learners.find((row) => row.id === userId) ?? null,
    });
  } catch (error) {
    return handlePeerError(error, res, "Could not load the role leaderboard.");
  }
};

export const getAlumni = async (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  const { page, limit } = pagination(req);

  try {
    const context = await getPeerContext(prisma, userId);
    const peers = await getRolePeerData(prisma, context.role.id);
    return res.json({
      community: { roleId: context.role.id, roleTitle: context.role.title },
      ...paginate(peers.alumni, page, limit),
    });
  } catch (error) {
    return handlePeerError(error, res, "Could not load role Alumni.");
  }
};

const activityMessage = (type: string, actorName: string, technologyName: string | null) => {
  if (type === "PATH_CHANGED") return `${actorName} changed learning specialization.`;
  return `${actorName} completed ${technologyName || "a technology milestone"}.`;
};

export const getCommunityFeed = async (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  const cursor = typeof req.query.cursor === "string" ? req.query.cursor : undefined;
  const requestedLimit = Number(req.query.limit ?? 20);
  const limit = Number.isFinite(requestedLimit) ? Math.min(50, Math.max(1, requestedLimit)) : 20;

  try {
    const context = await getPeerContext(prisma, userId);
    const activities = await prisma.competitionActivity.findMany({
      where: { roleId: context.role.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        type: true,
        actorId: true,
        technologyName: true,
        percentAfter: true,
        createdAt: true,
        actor: {
          select: {
            id: true,
            studentProfile: {
              select: { username: true, firstName: true, lastName: true, avatarUrl: true },
            },
          },
        },
        _count: { select: { cheers: true } },
        cheers: { where: { senderId: userId }, select: { id: true } },
      },
    });

    const hasMore = activities.length > limit;
    const page = hasMore ? activities.slice(0, limit) : activities;
    const items = page.map((activity) => {
      const actor = activity.actor ? presentPeerUser(activity.actor) : null;
      const actorName = actor?.displayName ?? context.role.title;
      const isOwnMilestone = activity.type === "MILESTONE_REACHED" && activity.actorId === userId;
      return {
        id: activity.id,
        type: activity.type,
        actor,
        message: isOwnMilestone
          ? `Congratulations! You have completed ${activity.technologyName || "a technology milestone"}.`
          : activityMessage(activity.type, actorName, activity.technologyName),
        technologyName: activity.technologyName,
        percentAfter: activity.percentAfter,
        createdAt: activity.createdAt,
        cheerCount: activity._count.cheers,
        hasCheered: activity.cheers.length > 0,
        canCheer: Boolean(activity.actorId && activity.actorId !== userId),
      };
    });

    return res.json({ items, nextCursor: hasMore ? page[page.length - 1]?.id ?? null : null });
  } catch (error) {
    return handlePeerError(error, res, "Could not load community activity.");
  }
};

const cheerTemplates = new Set<string>(Object.values(CheerTemplate));

export const addCheer = async (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  const activityId = typeof req.params.activityId === "string" ? req.params.activityId : null;
  const template = req.body?.template;
  if (!activityId || typeof template !== "string" || !cheerTemplates.has(template)) {
    return res.status(400).json({ message: "Choose a valid encouragement." });
  }

  try {
    const context = await getPeerContext(prisma, userId);
    const activity = await prisma.competitionActivity.findFirst({
      where: { id: activityId, roleId: context.role.id },
      select: { actorId: true },
    });
    if (!activity?.actorId || activity.actorId === userId) {
      return res.status(400).json({ message: "This activity cannot receive a cheer." });
    }

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const sentToday = await prisma.cheer.count({ where: { senderId: userId, createdAt: { gte: startOfDay } } });
    if (sentToday >= 10) return res.status(429).json({ message: "Daily cheer limit reached." });

    const sender = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        studentProfile: {
          select: { username: true, firstName: true, lastName: true, avatarUrl: true },
        },
      },
    });
    const senderName = presentPeerUser(sender).displayName;
    const result = await prisma.$transaction(async (tx) => {
      const cheer = await tx.cheer.create({
        data: { senderId: userId, activityId, template: template as CheerTemplate },
        select: { id: true },
      });
      const notification = await createNotificationWithOutbox(tx, {
        userId: activity.actorId!,
        type: "CHEER",
        title: `${senderName} cheered your progress`,
        body: "A peer sent you encouragement in the DevGrid community.",
        targetUrl: "/peers",
        data: { activityId, template },
      });
      return { cheer, notification };
    });

    broadcastToRole(context.role.id, "feed.updated", { activityId });
    broadcastToUser(activity.actorId, "notification.created", { notificationId: result.notification.id });
    triggerOutboxProcessing();
    return res.status(201).json({ id: result.cheer.id });
  } catch (error: unknown) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return res.status(409).json({ message: "You already cheered this activity." });
    }
    return handlePeerError(error, res, "Could not send encouragement.");
  }
};

export const streamPeers = async (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;

  try {
    const context = await getPeerContext(prisma, userId);
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    addPeerStream(userId, context.role.id, res);
  } catch (error) {
    handlePeerError(error, res, "Could not open the peer stream.");
  }
};
