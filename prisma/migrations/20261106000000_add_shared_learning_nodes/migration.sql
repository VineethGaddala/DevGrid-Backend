-- Normalize the embedded path curriculum into a reusable node library. The
-- original JSON stays in place as a compatibility read-model during rollout.
CREATE TABLE "LearningNode" (
    "id" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "icon" TEXT NOT NULL DEFAULT 'school',
    "technologies" TEXT[] NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LearningNode_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "LearningResource" (
    "id" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LearningResource_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PathNode" (
    "pathId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    CONSTRAINT "PathNode_pkey" PRIMARY KEY ("pathId", "nodeId")
);

CREATE INDEX "LearningNode_roleId_title_idx" ON "LearningNode"("roleId", "title");
CREATE INDEX "LearningResource_nodeId_idx" ON "LearningResource"("nodeId");
CREATE UNIQUE INDEX "PathNode_pathId_order_key" ON "PathNode"("pathId", "order");
CREATE INDEX "PathNode_nodeId_idx" ON "PathNode"("nodeId");

-- Every existing path node becomes an independently editable library entry.
-- Admins can explicitly share nodes after reviewing their content.
WITH extracted_nodes AS (
  SELECT p."id" AS "pathId", p."roleId", item.ordinality::int AS "order",
         item.value AS node,
         COALESCE(NULLIF(item.value->>'id', ''), gen_random_uuid()::text) AS "nodeId"
  FROM "Path" p
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(p."technologiesJson"::jsonb, '[]'::jsonb)) WITH ORDINALITY AS item(value, ordinality)
), inserted_nodes AS (
  INSERT INTO "LearningNode" ("id", "roleId", "title", "icon", "technologies", "createdAt", "updatedAt")
  SELECT "nodeId", "roleId", COALESCE(NULLIF(trim(node->>'title'), ''), NULLIF(trim(node->>'name'), ''), 'Untitled node'),
         COALESCE(NULLIF(trim(node->>'icon'), ''), 'school'),
         ARRAY(SELECT DISTINCT trim(value) FROM jsonb_array_elements_text(CASE WHEN node ? 'technologies' THEN COALESCE(node->'technologies', '[]'::jsonb) ELSE jsonb_build_array(node->>'name') END) value WHERE trim(value) <> ''),
         CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
  FROM extracted_nodes
  ON CONFLICT ("id") DO NOTHING
  RETURNING "id"
)
INSERT INTO "PathNode" ("pathId", "nodeId", "order")
SELECT "pathId", "nodeId", "order" FROM extracted_nodes;

WITH extracted_resources AS (
  SELECT pn."nodeId", resource.value AS resource
  FROM "Path" p
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(p."technologiesJson"::jsonb, '[]'::jsonb)) WITH ORDINALITY AS node(value, ordinality)
  JOIN "PathNode" pn ON pn."pathId" = p."id" AND pn."order" = node.ordinality::int
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(node.value->'resources', '[]'::jsonb)) AS resource(value)
)
INSERT INTO "LearningResource" ("id", "nodeId", "title", "url", "type", "isPrimary", "createdAt", "updatedAt")
SELECT COALESCE(NULLIF(resource->>'id', ''), gen_random_uuid()::text), "nodeId",
       COALESCE(NULLIF(trim(resource->>'title'), ''), 'Untitled resource'),
       COALESCE(NULLIF(trim(resource->>'url'), ''), 'about:blank'),
       COALESCE(NULLIF(upper(trim(resource->>'type')), ''), 'VIDEO'),
       COALESCE((resource->>'isPrimary')::boolean, false), CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM extracted_resources
ON CONFLICT ("id") DO NOTHING
;

ALTER TABLE "LearningNode" ADD CONSTRAINT "LearningNode_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LearningResource" ADD CONSTRAINT "LearningResource_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "LearningNode"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PathNode" ADD CONSTRAINT "PathNode_pathId_fkey" FOREIGN KEY ("pathId") REFERENCES "Path"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PathNode" ADD CONSTRAINT "PathNode_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "LearningNode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
