/*
  Warnings:

  - The values [TECHNOLOGY_COMPLETED,CYCLE_STARTED,CYCLE_ENDED] on the enum `CompetitionActivityType` will be removed. If these variants are still used in the database, this will fail.
  - The values [CYCLE] on the enum `NotificationType` will be removed. If these variants are still used in the database, this will fail.
  - You are about to drop the column `recipientId` on the `Cheer` table. All the data in the column will be lost.
  - You are about to drop the column `leagueId` on the `CompetitionActivity` table. All the data in the column will be lost.
  - You are about to drop the column `metadata` on the `CompetitionActivity` table. All the data in the column will be lost.
  - You are about to drop the column `cyclePush` on the `NotificationPreference` table. All the data in the column will be lost.
  - You are about to drop the column `userAgent` on the `PushSubscription` table. All the data in the column will be lost.
  - You are about to drop the `CompetitionCycle` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `CompetitionProfile` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `PeerLeague` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `PeerLeagueMember` table. If the table is not empty, all the data it contains will be lost.

*/
-- AlterEnum
BEGIN;
CREATE TYPE "CompetitionActivityType_new" AS ENUM ('MILESTONE_REACHED', 'PATH_CHANGED');
ALTER TABLE "CompetitionActivity" ALTER COLUMN "type" TYPE "CompetitionActivityType_new" USING ("type"::text::"CompetitionActivityType_new");
ALTER TYPE "CompetitionActivityType" RENAME TO "CompetitionActivityType_old";
ALTER TYPE "CompetitionActivityType_new" RENAME TO "CompetitionActivityType";
DROP TYPE "public"."CompetitionActivityType_old";
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "NotificationType_new" AS ENUM ('CHEER', 'MILESTONE', 'WEEKLY_DIGEST');
ALTER TABLE "Notification" ALTER COLUMN "type" TYPE "NotificationType_new" USING ("type"::text::"NotificationType_new");
ALTER TYPE "NotificationType" RENAME TO "NotificationType_old";
ALTER TYPE "NotificationType_new" RENAME TO "NotificationType";
DROP TYPE "public"."NotificationType_old";
COMMIT;

-- DropForeignKey
ALTER TABLE "Cheer" DROP CONSTRAINT "Cheer_recipientId_fkey";

-- DropForeignKey
ALTER TABLE "CompetitionActivity" DROP CONSTRAINT "CompetitionActivity_leagueId_fkey";

-- DropForeignKey
ALTER TABLE "CompetitionCycle" DROP CONSTRAINT "CompetitionCycle_roleId_fkey";

-- DropForeignKey
ALTER TABLE "CompetitionProfile" DROP CONSTRAINT "CompetitionProfile_userId_fkey";

-- DropForeignKey
ALTER TABLE "PeerLeague" DROP CONSTRAINT "PeerLeague_cycleId_fkey";

-- DropForeignKey
ALTER TABLE "PeerLeagueMember" DROP CONSTRAINT "PeerLeagueMember_cycleId_fkey";

-- DropForeignKey
ALTER TABLE "PeerLeagueMember" DROP CONSTRAINT "PeerLeagueMember_leagueId_fkey";

-- DropForeignKey
ALTER TABLE "PeerLeagueMember" DROP CONSTRAINT "PeerLeagueMember_userId_fkey";

-- DropIndex
DROP INDEX "Cheer_recipientId_createdAt_idx";

-- DropIndex
DROP INDEX "CompetitionActivity_leagueId_createdAt_idx";

-- DropIndex
DROP INDEX "CompetitionActivity_roleId_createdAt_idx";

-- AlterTable
ALTER TABLE "Cheer" DROP COLUMN "recipientId";

-- AlterTable
ALTER TABLE "CompetitionActivity" DROP COLUMN "leagueId",
DROP COLUMN "metadata";

-- AlterTable
ALTER TABLE "NotificationPreference" DROP COLUMN "cyclePush";

-- AlterTable
ALTER TABLE "PushSubscription" DROP COLUMN "userAgent";

-- DropTable
DROP TABLE "CompetitionCycle";

-- DropTable
DROP TABLE "CompetitionProfile";

-- DropTable
DROP TABLE "PeerLeague";

-- DropTable
DROP TABLE "PeerLeagueMember";

-- DropEnum
DROP TYPE "CompetitionCycleStatus";

-- CreateIndex
CREATE INDEX "Cheer_activityId_idx" ON "Cheer"("activityId");

-- CreateIndex
CREATE INDEX "CompetitionActivity_roleId_createdAt_id_idx" ON "CompetitionActivity"("roleId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "UserPath_userId_isActive_idx" ON "UserPath"("userId", "isActive");

-- CreateIndex
CREATE INDEX "UserPath_pathId_isActive_idx" ON "UserPath"("pathId", "isActive");
