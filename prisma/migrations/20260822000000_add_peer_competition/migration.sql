-- AlterTable
ALTER TABLE "UserTechnologyProgress"
ADD COLUMN "completedAt" TIMESTAMP(3),
ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "UserTechnologyProgress" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- CreateEnum
CREATE TYPE "CompetitionVisibility" AS ENUM ('PUBLIC', 'ANONYMOUS');
CREATE TYPE "CompetitionCycleStatus" AS ENUM ('ACTIVE', 'COMPLETED');
CREATE TYPE "CompetitionActivityType" AS ENUM ('TECHNOLOGY_COMPLETED', 'MILESTONE_REACHED', 'PATH_CHANGED', 'CYCLE_STARTED', 'CYCLE_ENDED');
CREATE TYPE "CheerTemplate" AS ENUM ('NICE_PROGRESS', 'KEEP_GOING', 'STRONG_FINISH');
CREATE TYPE "NotificationType" AS ENUM ('CHEER', 'MILESTONE', 'CYCLE', 'WEEKLY_DIGEST');
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "CompetitionProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "visibility" "CompetitionVisibility" NOT NULL DEFAULT 'PUBLIC',
    "aliasSeed" TEXT NOT NULL,
    "lastActiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CompetitionProfile_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CompetitionCycle" (
    "id" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "status" "CompetitionCycleStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CompetitionCycle_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PeerLeague" (
    "id" TEXT NOT NULL,
    "cycleId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "capacity" INTEGER NOT NULL DEFAULT 25,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PeerLeague_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PeerLeagueMember" (
    "id" TEXT NOT NULL,
    "cycleId" TEXT NOT NULL,
    "leagueId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "pathIdSnapshot" TEXT NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leftAt" TIMESTAMP(3),
    CONSTRAINT "PeerLeagueMember_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CompetitionActivity" (
    "id" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "leagueId" TEXT,
    "actorId" TEXT,
    "type" "CompetitionActivityType" NOT NULL,
    "technologyName" TEXT,
    "percentAfter" INTEGER,
    "metadata" JSONB,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CompetitionActivity_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Cheer" (
    "id" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "activityId" TEXT NOT NULL,
    "template" "CheerTemplate" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Cheer_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "NotificationType" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "targetUrl" TEXT,
    "data" JSONB,
    "readAt" TIMESTAMP(3),
    "pushedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "NotificationPreference" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "pushEnabled" BOOLEAN NOT NULL DEFAULT false,
    "cheersPush" BOOLEAN NOT NULL DEFAULT true,
    "milestonesPush" BOOLEAN NOT NULL DEFAULT true,
    "cyclePush" BOOLEAN NOT NULL DEFAULT true,
    "digestPush" BOOLEAN NOT NULL DEFAULT true,
    "quietHoursStart" INTEGER,
    "quietHoursEnd" INTEGER,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PushSubscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "expirationTime" BIGINT,
    "userAgent" TEXT,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OutboxJob" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "dedupeKey" TEXT,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "lockedAt" TIMESTAMP(3),
    "lockedBy" TEXT,
    "processedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OutboxJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CompetitionProfile_userId_key" ON "CompetitionProfile"("userId");
CREATE INDEX "CompetitionProfile_lastActiveAt_idx" ON "CompetitionProfile"("lastActiveAt");
CREATE UNIQUE INDEX "CompetitionCycle_roleId_startsAt_key" ON "CompetitionCycle"("roleId", "startsAt");
CREATE INDEX "CompetitionCycle_status_endsAt_idx" ON "CompetitionCycle"("status", "endsAt");
CREATE UNIQUE INDEX "PeerLeague_cycleId_name_key" ON "PeerLeague"("cycleId", "name");
CREATE INDEX "PeerLeague_cycleId_idx" ON "PeerLeague"("cycleId");
CREATE UNIQUE INDEX "PeerLeagueMember_cycleId_userId_key" ON "PeerLeagueMember"("cycleId", "userId");
CREATE INDEX "PeerLeagueMember_leagueId_leftAt_idx" ON "PeerLeagueMember"("leagueId", "leftAt");
CREATE INDEX "PeerLeagueMember_userId_leftAt_idx" ON "PeerLeagueMember"("userId", "leftAt");
CREATE UNIQUE INDEX "CompetitionActivity_dedupeKey_key" ON "CompetitionActivity"("dedupeKey");
CREATE INDEX "CompetitionActivity_roleId_createdAt_idx" ON "CompetitionActivity"("roleId", "createdAt");
CREATE INDEX "CompetitionActivity_leagueId_createdAt_idx" ON "CompetitionActivity"("leagueId", "createdAt");
CREATE UNIQUE INDEX "Cheer_senderId_activityId_key" ON "Cheer"("senderId", "activityId");
CREATE INDEX "Cheer_recipientId_createdAt_idx" ON "Cheer"("recipientId", "createdAt");
CREATE INDEX "Cheer_senderId_createdAt_idx" ON "Cheer"("senderId", "createdAt");
CREATE INDEX "Notification_userId_readAt_createdAt_idx" ON "Notification"("userId", "readAt", "createdAt");
CREATE UNIQUE INDEX "NotificationPreference_userId_key" ON "NotificationPreference"("userId");
CREATE UNIQUE INDEX "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint");
CREATE INDEX "PushSubscription_userId_idx" ON "PushSubscription"("userId");
CREATE UNIQUE INDEX "OutboxJob_dedupeKey_key" ON "OutboxJob"("dedupeKey");
CREATE INDEX "OutboxJob_status_availableAt_idx" ON "OutboxJob"("status", "availableAt");

-- AddForeignKey
ALTER TABLE "CompetitionProfile" ADD CONSTRAINT "CompetitionProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompetitionCycle" ADD CONSTRAINT "CompetitionCycle_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PeerLeague" ADD CONSTRAINT "PeerLeague_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "CompetitionCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PeerLeagueMember" ADD CONSTRAINT "PeerLeagueMember_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "CompetitionCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PeerLeagueMember" ADD CONSTRAINT "PeerLeagueMember_leagueId_fkey" FOREIGN KEY ("leagueId") REFERENCES "PeerLeague"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PeerLeagueMember" ADD CONSTRAINT "PeerLeagueMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompetitionActivity" ADD CONSTRAINT "CompetitionActivity_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompetitionActivity" ADD CONSTRAINT "CompetitionActivity_leagueId_fkey" FOREIGN KEY ("leagueId") REFERENCES "PeerLeague"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CompetitionActivity" ADD CONSTRAINT "CompetitionActivity_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Cheer" ADD CONSTRAINT "Cheer_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Cheer" ADD CONSTRAINT "Cheer_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Cheer" ADD CONSTRAINT "Cheer_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "CompetitionActivity"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
