ALTER TABLE "Path"
ADD COLUMN "fresherDemand" INTEGER NOT NULL DEFAULT 50;

ALTER TABLE "Path"
ADD CONSTRAINT "Path_fresherDemand_range" CHECK ("fresherDemand" >= 0 AND "fresherDemand" <= 100);
