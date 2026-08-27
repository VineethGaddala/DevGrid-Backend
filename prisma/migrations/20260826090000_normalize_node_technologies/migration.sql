-- Split legacy comma-delimited technology labels into distinct JSON-array and PostgreSQL-array values.
WITH normalized_paths AS (
  SELECT path.id, jsonb_agg(
    node_item.node || jsonb_build_object(
      'technologies',
      COALESCE((
        SELECT jsonb_agg(to_jsonb(parts.technology) ORDER BY parts.first_position)
        FROM (
          SELECT trim(split.part) AS technology,
                 min(technology_item.ordinality * 100000 + split.ordinality) AS first_position
          FROM jsonb_array_elements_text(
            COALESCE(node_item.node -> 'technologies', jsonb_build_array(node_item.node ->> 'name'))
          ) WITH ORDINALITY AS technology_item(value, ordinality)
          CROSS JOIN LATERAL regexp_split_to_table(technology_item.value, '\s*,\s*') WITH ORDINALITY AS split(part, ordinality)
          WHERE trim(split.part) <> ''
          GROUP BY trim(split.part)
        ) AS parts
      ), '[]'::jsonb)
    )
    ORDER BY node_item.ordinality
  ) AS nodes
  FROM "Path" AS path
  CROSS JOIN LATERAL jsonb_array_elements(path."technologiesJson") WITH ORDINALITY AS node_item(node, ordinality)
  WHERE jsonb_typeof(path."technologiesJson") = 'array'
  GROUP BY path.id
)
UPDATE "Path" AS path
SET "technologiesJson" = normalized_paths.nodes
FROM normalized_paths
WHERE path.id = normalized_paths.id;

UPDATE "ResourceAssessment" AS assessment
SET "nodeTechnologies" = normalized.technologies
FROM (
  SELECT assessment_source.id,
         ARRAY(
           SELECT jsonb_array_elements_text(node.node -> 'technologies')
         ) AS technologies
  FROM "ResourceAssessment" AS assessment_source
  JOIN "Path" AS path ON path.id = assessment_source."pathId"
  CROSS JOIN LATERAL jsonb_array_elements(path."technologiesJson") AS node(node)
  WHERE node.node ->> 'id' = assessment_source."nodeId"
) AS normalized
WHERE assessment.id = normalized.id;
