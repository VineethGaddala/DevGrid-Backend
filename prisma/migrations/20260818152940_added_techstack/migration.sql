-- AlterTable
ALTER TABLE "Role" ADD COLUMN     "availability" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "techStack" TEXT[] DEFAULT ARRAY[]::TEXT[];
