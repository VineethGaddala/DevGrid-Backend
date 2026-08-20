-- CreateEnum
CREATE TYPE "ProgressStatus" AS ENUM ('LOCKED', 'ACTIVE', 'COMPLETED');

-- CreateTable
CREATE TABLE "UserPath" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "pathId" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserPath_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserTechnologyProgress" (
    "id" TEXT NOT NULL,
    "userPathId" TEXT NOT NULL,
    "technologyName" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "status" "ProgressStatus" NOT NULL DEFAULT 'LOCKED',

    CONSTRAINT "UserTechnologyProgress_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UserPath_userId_pathId_key" ON "UserPath"("userId", "pathId");

-- CreateIndex
CREATE UNIQUE INDEX "UserTechnologyProgress_userPathId_technologyName_key" ON "UserTechnologyProgress"("userPathId", "technologyName");

-- AddForeignKey
ALTER TABLE "UserPath" ADD CONSTRAINT "UserPath_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserPath" ADD CONSTRAINT "UserPath_pathId_fkey" FOREIGN KEY ("pathId") REFERENCES "Path"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserTechnologyProgress" ADD CONSTRAINT "UserTechnologyProgress_userPathId_fkey" FOREIGN KEY ("userPathId") REFERENCES "UserPath"("id") ON DELETE CASCADE ON UPDATE CASCADE;
