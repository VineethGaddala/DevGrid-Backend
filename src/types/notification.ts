import type { NotificationType, Prisma } from "../generated/prisma/client";

export interface NotificationInput {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  targetUrl?: string;
  data?: Prisma.InputJsonValue;
}
