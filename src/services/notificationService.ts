import "dotenv/config";
import { hostname } from "os";
import webpush from "web-push";
import { NotificationType, Prisma } from "../generated/prisma/client";
import { DatabaseClient, prisma } from "../lib/prisma";
import type { NotificationInput } from "../types/notification";
import { processAssessmentGeneration } from "./assessmentGenerationService";
import { GroqRequestError } from "./groqAssessmentService";

class QuietHoursDelay extends Error {}

export const createNotificationWithOutbox = async (db: DatabaseClient, input: NotificationInput) => {
  const notification = await db.notification.create({
    data: {
      userId: input.userId,
      type: input.type,
      title: input.title,
      body: input.body,
      ...(input.targetUrl ? { targetUrl: input.targetUrl } : {}),
      ...(input.data ? { data: input.data } : {}),
    },
    select: { id: true },
  });

  await db.outboxJob.create({
    data: {
      type: "PUSH_NOTIFICATION",
      payload: { notificationId: notification.id },
      dedupeKey: `push:${notification.id}`,
    },
    select: { id: true },
  });

  return notification;
};

const notificationCategoryEnabled = (
  type: NotificationType,
  preference: {
    cheersPush: boolean;
    milestonesPush: boolean;
  },
) => {
  if (type === "CHEER") return preference.cheersPush;
  return preference.milestonesPush;
};

const localMinuteOfDay = (date: Date, timezone: string) => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((part) => part.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
};

const isQuietTime = (
  date: Date,
  preference: { quietHoursStart: number | null; quietHoursEnd: number | null; timezone: string },
) => {
  if (preference.quietHoursStart === null || preference.quietHoursEnd === null) return false;
  try {
    const minute = localMinuteOfDay(date, preference.timezone);
    if (preference.quietHoursStart === preference.quietHoursEnd) return false;
    if (preference.quietHoursStart < preference.quietHoursEnd) {
      return minute >= preference.quietHoursStart && minute < preference.quietHoursEnd;
    }
    return minute >= preference.quietHoursStart || minute < preference.quietHoursEnd;
  } catch {
    return false;
  }
};

const configureWebPush = () => {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return false;

  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || "mailto:notifications@devgrid.local",
    publicKey,
    privateKey,
  );
  return true;
};

export const deliverPushNotification = async (notificationId: string) => {
  const notification = await prisma.notification.findUnique({
    where: { id: notificationId },
    select: {
      id: true,
      type: true,
      title: true,
      body: true,
      targetUrl: true,
      pushedAt: true,
      user: {
        select: {
          notificationPreference: {
            select: {
              pushEnabled: true,
              cheersPush: true,
              milestonesPush: true,
              quietHoursStart: true,
              quietHoursEnd: true,
              timezone: true,
            },
          },
          pushSubscriptions: {
            select: {
              id: true,
              endpoint: true,
              expirationTime: true,
              p256dh: true,
              auth: true,
            },
          },
        },
      },
    },
  });

  if (!notification || notification.pushedAt) return;
  const preference = notification.user.notificationPreference;
  if (!preference?.pushEnabled || !notificationCategoryEnabled(notification.type, preference)) return;
  if (isQuietTime(new Date(), preference)) throw new QuietHoursDelay("Push delivery is inside quiet hours.");
  if (!configureWebPush()) return;

  const payload = JSON.stringify({
    title: notification.title,
    body: notification.body,
    url: notification.targetUrl || "/notifications",
    notificationId: notification.id,
    tag: `devgrid-${notification.type.toLocaleLowerCase()}`,
  });

  let delivered = false;
  for (const subscription of notification.user.pushSubscriptions) {
    try {
      await webpush.sendNotification(
        {
          endpoint: subscription.endpoint,
          expirationTime: subscription.expirationTime ? Number(subscription.expirationTime) : null,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth },
        },
        payload,
        { TTL: 24 * 60 * 60, urgency: notification.type === "CHEER" ? "high" : "normal" },
      );
      delivered = true;
      await prisma.pushSubscription.update({
        where: { id: subscription.id },
        data: { lastUsedAt: new Date() },
      });
    } catch (error: unknown) {
      const statusCode =
        typeof error === "object" && error && "statusCode" in error
          ? Number((error as { statusCode?: number }).statusCode)
          : null;
      if (statusCode === 404 || statusCode === 410) {
        await prisma.pushSubscription.delete({ where: { id: subscription.id } });
        continue;
      }
      throw error;
    }
  }

  if (delivered) {
    await prisma.notification.update({ where: { id: notification.id }, data: { pushedAt: new Date() } });
  }
};

const parsePayload = (payload: Prisma.JsonValue) =>
  payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as Record<string, Prisma.JsonValue>)
    : {};

const handleOutboxJob = async (type: string, payload: Prisma.JsonValue) => {
  const parsed = parsePayload(payload);
  if (type === "PUSH_NOTIFICATION" && typeof parsed.notificationId === "string") {
    await deliverPushNotification(parsed.notificationId);
    return;
  }
  if (type === "ASSESSMENT_GENERATION") {
    await processAssessmentGeneration(parsed);
    return;
  }
  throw new Error(`Unsupported outbox job type: ${type}`);
};

export const processOutboxBatch = async () => {
  const staleLock = new Date(Date.now() - 5 * 60 * 1000);
  await prisma.outboxJob.updateMany({
    where: { status: "PROCESSING", lockedAt: { lt: staleLock } },
    data: { status: "PENDING", lockedAt: null, lockedBy: null },
  });

  const jobs = await prisma.outboxJob.findMany({
    where: { status: "PENDING", availableAt: { lte: new Date() } },
    orderBy: { createdAt: "asc" },
    take: 20,
    select: {
      id: true,
      type: true,
      payload: true,
      attempts: true,
      maxAttempts: true,
    },
  });

  for (const job of jobs) {
    const workerId = `${hostname()}:${process.pid}`;
    const claimed = await prisma.outboxJob.updateMany({
      where: { id: job.id, status: "PENDING" },
      data: {
        status: "PROCESSING",
        lockedAt: new Date(),
        lockedBy: workerId,
        attempts: { increment: 1 },
      },
    });
    if (!claimed.count) continue;

    try {
      await handleOutboxJob(job.type, job.payload);
      await prisma.outboxJob.update({
        where: { id: job.id },
        data: { status: "COMPLETED", processedAt: new Date(), lockedAt: null, lockedBy: null },
      });
    } catch (error: unknown) {
      if (error instanceof QuietHoursDelay) {
        await prisma.outboxJob.update({
          where: { id: job.id },
          data: {
            status: "PENDING",
            attempts: job.attempts,
            availableAt: new Date(Date.now() + 60 * 60 * 1000),
            lockedAt: null,
            lockedBy: null,
            lastError: null,
          },
        });
        continue;
      }
      if (error instanceof GroqRequestError && error.retryable) {
        const attempts = job.attempts + 1;
        const failed = attempts >= job.maxAttempts;
        await prisma.outboxJob.update({
          where: { id: job.id },
          data: {
            status: failed ? "FAILED" : "PENDING",
            availableAt: new Date(Date.now() + (error.retryAfterMs ?? Math.min(60, 2 ** attempts) * 60 * 1000)),
            lockedAt: null, lockedBy: null, lastError: error.message.slice(0, 1000),
          },
        });
        if (failed && job.type === "ASSESSMENT_GENERATION") {
          const parsed = parsePayload(job.payload);
          if (typeof parsed.assessmentId === "string") await prisma.resourceAssessment.updateMany({
            where: { id: parsed.assessmentId, status: { in: ["GENERATION_QUEUED", "GENERATING"] } },
            data: { status: "FAILED", generationError: "Groq remained unavailable after all retry attempts." },
          });
        }
        continue;
      }
      const attempts = job.attempts + 1;
      const failed = attempts >= job.maxAttempts;
      const message = error instanceof Error ? error.message : "Unknown worker error";
      await prisma.outboxJob.update({
        where: { id: job.id },
        data: {
          status: failed ? "FAILED" : "PENDING",
          availableAt: new Date(Date.now() + Math.min(60, 2 ** attempts) * 60 * 1000),
          lockedAt: null,
          lockedBy: null,
          lastError: message.slice(0, 1000),
        },
      });
    }
  }
};
