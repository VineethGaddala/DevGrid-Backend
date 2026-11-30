import { Request, Response } from "express";
import { prisma } from "../lib/prisma";

const getUserId = (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) res.status(401).json({ message: "User not authenticated." });
  return userId;
};

export const getNotifications = async (req: Request, res: Response) => {
  const userId = getUserId(req, res);
  if (!userId) return;
  const requestedLimit = Number(req.query.limit ?? 50);
  const limit = Number.isFinite(requestedLimit) ? Math.min(100, Math.max(1, requestedLimit)) : 50;

  try {
    const [items, unreadCount, preferences] = await Promise.all([
      prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: limit }),
      prisma.notification.count({ where: { userId, readAt: null } }),
      prisma.notificationPreference.upsert({
        where: { userId },
        update: {},
        create: { userId },
      }),
    ]);
    return res.json({ items, unreadCount, preferences });
  } catch (error) {
    console.error("Could not load notifications:", error);
    return res.status(500).json({ message: "Could not load notifications." });
  }
};

export const markNotificationRead = async (req: Request, res: Response) => {
  const userId = getUserId(req, res);
  if (!userId) return;
  const id = typeof req.params.id === "string" ? req.params.id : null;
  if (!id) return res.status(400).json({ message: "Invalid notification ID." });

  const updated = await prisma.notification.updateMany({
    where: { id, userId },
    data: { readAt: new Date() },
  });
  if (!updated.count) return res.status(404).json({ message: "Notification not found." });
  return res.json({ id, read: true });
};

export const updateNotificationPreferences = async (req: Request, res: Response) => {
  const userId = getUserId(req, res);
  if (!userId) return;
  const allowedBooleans = ["pushEnabled", "cheersPush", "milestonesPush", "projectsPush"] as const;
  const data: Record<string, boolean> = {};

  for (const key of allowedBooleans) {
    if (key in req.body) {
      if (typeof req.body[key] !== "boolean") return res.status(400).json({ message: `${key} must be boolean.` });
      data[key] = req.body[key];
    }
  }

  const preferences = await prisma.notificationPreference.upsert({
    where: { userId },
    update: data,
    create: { userId, ...data },
  });
  return res.json(preferences);
};
