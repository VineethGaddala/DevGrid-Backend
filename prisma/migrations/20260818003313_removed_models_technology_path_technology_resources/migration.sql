/*
  Warnings:

  - You are about to drop the `PathTechnology` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `Resource` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `Technology` table. If the table is not empty, all the data it contains will be lost.
  - Added the required column `salary` to the `Path` table without a default value. This is not possible if the table is not empty.
  - Added the required column `technologiesJson` to the `Path` table without a default value. This is not possible if the table is not empty.

*/
-- DropForeignKey
ALTER TABLE "PathTechnology" DROP CONSTRAINT "PathTechnology_pathId_fkey";

-- DropForeignKey
ALTER TABLE "PathTechnology" DROP CONSTRAINT "PathTechnology_technologyId_fkey";

-- DropForeignKey
ALTER TABLE "Resource" DROP CONSTRAINT "Resource_technologyId_fkey";

-- AlterTable
ALTER TABLE "Path" ADD COLUMN     "employers" TEXT[],
ADD COLUMN     "salary" TEXT NOT NULL,
ADD COLUMN     "technologiesJson" JSONB NOT NULL;

-- DropTable
DROP TABLE "PathTechnology";

-- DropTable
DROP TABLE "Resource";

-- DropTable
DROP TABLE "Technology";
