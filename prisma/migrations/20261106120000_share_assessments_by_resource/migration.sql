-- A video resource belongs to a shared learning node, so its assessment bank
-- must no longer belong to one particular path.

-- Never silently discard independently prepared path banks. If resource IDs
-- collide, stop before changing the schema so an admin can choose which bank
-- to retain and update the data deliberately.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "ResourceAssessment"
    GROUP BY "resourceId"
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot share assessment banks: duplicate ResourceAssessment.resourceId values exist. Resolve the conflicting banks before retrying this migration.';
  END IF;
END $$;

DROP INDEX "ResourceAssessment_pathId_resourceId_key";
DROP INDEX "ResourceAssessment_pathId_nodeId_status_idx";
ALTER TABLE "ResourceAssessment" DROP CONSTRAINT "ResourceAssessment_pathId_fkey";
ALTER TABLE "ResourceAssessment" DROP COLUMN "pathId";

CREATE UNIQUE INDEX "ResourceAssessment_resourceId_key" ON "ResourceAssessment"("resourceId");
CREATE INDEX "ResourceAssessment_nodeId_status_idx" ON "ResourceAssessment"("nodeId", "status");
