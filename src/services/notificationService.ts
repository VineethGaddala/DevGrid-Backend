import "dotenv/config";
import webpush from "web-push";
import { NotificationType, Prisma } from "../generated/prisma/client";
import { DatabaseClient, prisma } from "../lib/prisma";
import type { NotificationInput } from "../types/notification";
import { processAssessmentGeneration } from "./assessmentGenerationService";
import { GroqRequestError } from "./groqAssessmentService";
import { AiReviewRequestError } from "./aiCodeReview/reviewGraph";
import { NonRetryableAiReviewError, processProjectAiReview } from "./aiCodeReview/projectAiReviewService";
import { GitHubFetchError } from "./githubRepoService";
import { NonRetryableAuthenticityError, processProjectAuthenticityCheck } from "./repoAuthenticity/projectAuthenticityService";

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
    projectsPush: boolean;
  },
) => {
  if (type === "CHEER") return preference.cheersPush;
  if (type === "PROJECT") return preference.projectsPush;
  return preference.milestonesPush;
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
              projectsPush: true,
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
  if (type === "PROJECT_AI_REVIEW") {
    await processProjectAiReview(parsed);
    return;
  }
  if (type === "PROJECT_AUTHENTICITY_CHECK") {
    await processProjectAuthenticityCheck(parsed);
    return;
  }
  throw new Error(`Unsupported outbox job type: ${type}`);
};

const markRelatedResourcesFailed = async (
  type: string,
  payload: Prisma.JsonValue,
  message: string,
) => {
  const parsed = parsePayload(payload);
  if (type === "ASSESSMENT_GENERATION" && typeof parsed.assessmentId === "string") {
    await prisma.resourceAssessment.updateMany({
      where: { id: parsed.assessmentId, status: { in: ["GENERATION_QUEUED", "GENERATING"] } },
      data: { status: "FAILED", generationError: message.slice(0, 1000) },
    });
  } else if (type === "PROJECT_AI_REVIEW" && typeof parsed.submissionId === "string") {
    await prisma.projectSubmission.updateMany({
      where: { id: parsed.submissionId, aiReviewStatus: { in: ["QUEUED", "PROCESSING"] } },
      data: { aiReviewStatus: "FAILED", aiReviewError: message.slice(0, 1000) },
    });
  } else if (type === "PROJECT_AUTHENTICITY_CHECK" && typeof parsed.submissionId === "string") {
    await prisma.projectSubmission.updateMany({
      where: { id: parsed.submissionId, authenticityStatus: { in: ["QUEUED", "PROCESSING"] } },
      data: { authenticityStatus: "FAILED", authenticityError: message.slice(0, 1000) },
    });
  }
};

const STALE_LOCK_MS = 15 * 60 * 1000;

export const processOutboxBatch = async (batchSize = 20) => {
  const staleLock = new Date(Date.now() - STALE_LOCK_MS);
  await prisma.outboxJob.updateMany({
    where: { status: "PROCESSING", lockedAt: { lt: staleLock } },
    data: { status: "PENDING", lockedAt: null },
  });

  const now = new Date();
  const clampedBatchSize = Math.max(1, Math.trunc(batchSize));

  // Prioritize fast jobs (push notifications, then authenticity checks) ahead of heavy LLM jobs
  // so notifications aren't starved and authenticity runs before AI code review.
  const [pushJobs, authenticityJobs, llmJobs] = await Promise.all([
    prisma.outboxJob.findMany({
      where: { status: "PENDING", availableAt: { lte: now }, type: "PUSH_NOTIFICATION" },
      orderBy: { createdAt: "asc" },
      take: clampedBatchSize,
      select: { id: true, type: true, payload: true, attempts: true, maxAttempts: true },
    }),
    prisma.outboxJob.findMany({
      where: { status: "PENDING", availableAt: { lte: now }, type: "PROJECT_AUTHENTICITY_CHECK" },
      orderBy: { createdAt: "asc" },
      take: clampedBatchSize,
      select: { id: true, type: true, payload: true, attempts: true, maxAttempts: true },
    }),
    prisma.outboxJob.findMany({
      where: {
        status: "PENDING",
        availableAt: { lte: now },
        type: { in: ["PROJECT_AI_REVIEW", "ASSESSMENT_GENERATION"] },
      },
      orderBy: [{ type: "desc" }, { createdAt: "asc" }], // PROJECT_AI_REVIEW before ASSESSMENT_GENERATION
      take: Math.max(1, Math.min(3, clampedBatchSize)),
      select: { id: true, type: true, payload: true, attempts: true, maxAttempts: true },
    }),
  ]);

  const jobs = [...pushJobs, ...authenticityJobs, ...llmJobs];

  for (const job of jobs) {
    const claimed = await prisma.outboxJob.updateMany({
      where: { id: job.id, status: "PENDING" },
      data: {
        status: "PROCESSING",
        lockedAt: new Date(),
        attempts: { increment: 1 },
      },
    });
    if (!claimed.count) continue;

    try {
      await handleOutboxJob(job.type, job.payload);
      await prisma.outboxJob.update({
        where: { id: job.id },
        data: { status: "COMPLETED", lockedAt: null },
      });
    } catch (error: unknown) {
      if (error instanceof NonRetryableAiReviewError || error instanceof NonRetryableAuthenticityError) {
        await prisma.outboxJob.update({
          where: { id: job.id },
          data: {
            status: "FAILED",
            lockedAt: null,
            lastError: error.message.slice(0, 1000),
          },
        });
        continue;
      }

      const retryableProviderError =
        (error instanceof GroqRequestError && error.retryable)
        || (error instanceof AiReviewRequestError && error.retryable)
        || (error instanceof GitHubFetchError && error.retryable);
      if (retryableProviderError) {
        const attempts = job.attempts + 1;
        const failed = attempts >= job.maxAttempts;
        await prisma.outboxJob.update({
          where: { id: job.id },
          data: {
            status: failed ? "FAILED" : "PENDING",
            availableAt: new Date(Date.now() + (error.retryAfterMs ?? Math.min(60, 2 ** attempts) * 60 * 1000)),
            lockedAt: null,
            lastError: error.message.slice(0, 1000),
          },
        });
        if (failed) {
          const failureMessage =
            job.type === "ASSESSMENT_GENERATION"
              ? "Groq remained unavailable after all retry attempts."
              : `Job failed after ${job.maxAttempts} attempts: ${error.message}`;
          await markRelatedResourcesFailed(job.type, job.payload, failureMessage);
        }
        continue;
      }

      const attempts = job.attempts + 1;
      const failed = attempts >= job.maxAttempts;
      const message = error instanceof Error ? error.message : "Unknown outbox error";
      await prisma.outboxJob.update({
        where: { id: job.id },
        data: {
          status: failed ? "FAILED" : "PENDING",
          availableAt: new Date(Date.now() + Math.min(60, 2 ** attempts) * 60 * 1000),
          lockedAt: null,
          lastError: message.slice(0, 1000),
        },
      });
      if (failed) {
        await markRelatedResourcesFailed(job.type, job.payload, message);
      }
    }
  }
};
