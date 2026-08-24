import { Request, Response } from "express";
import { prisma } from "../lib/prisma";

const getUserId = (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) res.status(401).json({ message: "User not authenticated." });
  return userId;
};

export const getVapidPublicKey = (req: Request, res: Response) => {
  if (!process.env.VAPID_PUBLIC_KEY) {
    return res.status(503).json({ message: "Web Push is not configured on this server." });
  }
  return res.json({ publicKey: process.env.VAPID_PUBLIC_KEY });
};

export const savePushSubscription = async (req: Request, res: Response) => {
  const userId = getUserId(req, res);
  if (!userId) return;
  const subscription = req.body?.subscription;
  const endpoint = subscription?.endpoint;
  const p256dh = subscription?.keys?.p256dh;
  const auth = subscription?.keys?.auth;

  if (typeof endpoint !== "string" || typeof p256dh !== "string" || typeof auth !== "string") {
    return res.status(400).json({ message: "Invalid Web Push subscription." });
  }

  try {
    const expiration = subscription.expirationTime;
    const saved = await prisma.pushSubscription.upsert({
      where: { endpoint },
      update: {
        userId,
        p256dh,
        auth,
        expirationTime: typeof expiration === "number" ? BigInt(Math.trunc(expiration)) : null,
      },
      create: {
        userId,
        endpoint,
        p256dh,
        auth,
        expirationTime: typeof expiration === "number" ? BigInt(Math.trunc(expiration)) : null,
      },
      select: { id: true },
    });
    await prisma.notificationPreference.upsert({
      where: { userId },
      update: { pushEnabled: true },
      create: { userId, pushEnabled: true },
    });
    return res.status(201).json(saved);
  } catch (error) {
    console.error("Could not save push subscription:", error);
    return res.status(500).json({ message: "Could not enable Web Push." });
  }
};

export const deletePushSubscription = async (req: Request, res: Response) => {
  const userId = getUserId(req, res);
  if (!userId) return;
  const id = typeof req.params.id === "string" ? req.params.id : null;
  if (!id) return res.status(400).json({ message: "Invalid subscription ID." });

  const removed = await prisma.pushSubscription.deleteMany({ where: { id, userId } });
  if (!removed.count) return res.status(404).json({ message: "Push subscription not found." });
  return res.status(204).send();
};
