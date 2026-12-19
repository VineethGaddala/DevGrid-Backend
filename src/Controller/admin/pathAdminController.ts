import { Request, Response } from "express";
import { prisma } from "../../lib/prisma";
import { LearningNodeValidationError, normalizeLearningNodes } from "../../services/learningNodeService";
import { getPathNodes, pathNodesInclude, SharedNodeError, syncSharedPathNodes, toLearningNodes } from "../../services/pathNodeLibraryService";

const sendError = (res: Response, status: number, message: string, code: string, details: unknown = {}) =>
  res.status(status).json({ message, code, details });

class PathConflictError extends Error {
  code: string;
  details: Record<string, unknown>;

  constructor(message: string, code: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "PathConflictError";
    this.code = code;
    this.details = details;
  }
}

const serializePath = <T extends { pathNodes: Parameters<typeof toLearningNodes>[0] }>(path: T) => {
  const { pathNodes, ...details } = path;
  return { ...details, technologiesJson: toLearningNodes(pathNodes) };
};

export const getAllPaths = async (_req: Request, res: Response) => {
  try {
    const paths = await prisma.path.findMany({ include: { role: true, ...pathNodesInclude } });
    return res.json(paths.map(serializePath));
  } catch (error) {
    console.error("Error fetching paths:", error);
    return sendError(res, 500, "Error fetching paths.", "PATH_FETCH_FAILED");
  }
};

export const getPathById = async (req: Request, res: Response) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (!id) return sendError(res, 400, "Invalid path ID.", "INVALID_PATH_ID");
  try {
    const path = await prisma.path.findUnique({ where: { id }, include: { role: true, ...pathNodesInclude } });
    if (!path) return sendError(res, 404, "Learning path not found.", "PATH_NOT_FOUND");
    return res.json(serializePath(path));
  } catch (error) {
    console.error(`Error fetching path ${id}:`, error);
    return sendError(res, 500, "Error fetching path.", "PATH_FETCH_FAILED");
  }
};

export const getPathByTitle = async (req: Request, res: Response) => {
  const title = typeof req.params.title === "string" ? decodeURIComponent(req.params.title) : "";
  if (!title) return sendError(res, 400, "Path title must be provided.", "INVALID_PATH_TITLE");
  try {
    const path = await prisma.path.findFirst({ where: { title }, include: { role: true, ...pathNodesInclude } });
    if (!path) return sendError(res, 404, "Learning path not found.", "PATH_NOT_FOUND");
    return res.json(serializePath(path));
  } catch (error) {
    console.error(`Error fetching path by title ${title}:`, error);
    return sendError(res, 500, "Error fetching path.", "PATH_FETCH_FAILED");
  }
};

export const listSharedNodes = async (req: Request, res: Response) => {
  const roleId = typeof req.query.roleId === "string" ? req.query.roleId : "";
  if (!roleId) return sendError(res, 400, "A role ID is required.", "INVALID_ROLE_ID");
  const nodes = await prisma.learningNode.findMany({
    where: { roleId, nodeType: "LESSON" },
    include: { resources: { orderBy: { createdAt: "asc" } }, pathLinks: { select: { pathId: true } } },
    orderBy: { title: "asc" },
  });
  return res.json(nodes.map((node) => ({ ...toLearningNodes([{ order: 0, node }])[0], usedByPathIds: node.pathLinks.map((link) => link.pathId) })));
};

export const createPath = async (req: Request, res: Response) => {
  const { title, description, complexity, salary, employers, fresherDemand, roleId, technologiesJson } = req.body;
  if (!title || !description || !complexity || !salary || !roleId || !Array.isArray(technologiesJson)) return sendError(res, 400, "All required path fields must be provided.", "INVALID_PATH");
  if (fresherDemand !== undefined && (!Number.isInteger(Number(fresherDemand)) || Number(fresherDemand) < 0 || Number(fresherDemand) > 100)) return sendError(res, 400, "Fresher demand must be a whole number from 0 to 100.", "INVALID_FRESHER_DEMAND");
  try {
    const nodes = normalizeLearningNodes(technologiesJson);
    const path = await prisma.$transaction(async (tx) => {
      const created = await tx.path.create({ data: {
        title: String(title).trim(), description: String(description).trim(), complexity: String(complexity).trim(), salary: String(salary).trim(),
        employers: Array.isArray(employers) ? employers.map(String) : [], roleId: String(roleId),
        ...(fresherDemand === undefined ? {} : { fresherDemand: Number(fresherDemand) }),
      } });
      await syncSharedPathNodes(tx, created.id, created.roleId, nodes);
      return created;
    });
    return res.status(201).json({ ...path, technologiesJson: await getPathNodes(path.id) });
  } catch (error: unknown) {
    if (error instanceof LearningNodeValidationError || error instanceof SharedNodeError) return sendError(res, 422, error.message, "INVALID_LEARNING_NODES");
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") return sendError(res, 409, "A path with this title already exists for the role.", "PATH_TITLE_CONFLICT");
    console.error("Error creating path:", error);
    return sendError(res, 500, "Error creating path.", "PATH_CREATE_FAILED");
  }
};

export const updatePath = async (req: Request, res: Response) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (!id) return sendError(res, 400, "Invalid path ID.", "INVALID_PATH_ID");
  if (req.body.fresherDemand !== undefined && (!Number.isInteger(Number(req.body.fresherDemand)) || Number(req.body.fresherDemand) < 0 || Number(req.body.fresherDemand) > 100)) return sendError(res, 400, "Fresher demand must be a whole number from 0 to 100.", "INVALID_FRESHER_DEMAND");
  try {
    const existing = await prisma.path.findUnique({ where: { id }, include: pathNodesInclude });
    if (!existing) return sendError(res, 404, "Learning path not found.", "PATH_NOT_FOUND");
    const forceRemoveNodes = req.body.forceRemoveNodes === true;
    const existingNodes = toLearningNodes(existing.pathNodes);
    const nodes = req.body.technologiesJson === undefined
      ? existingNodes
      : normalizeLearningNodes(req.body.technologiesJson, existingNodes);
    const removedNodeIds = existing.pathNodes.filter((link) => !nodes.some((node) => node.id === link.nodeId)).map((link) => link.nodeId);
    const removedLessonNodeIds = existing.pathNodes
      .filter((link) => link.node.nodeType === "LESSON" && !nodes.some((node) => node.id === link.nodeId))
      .map((link) => link.nodeId);
    const removedProjectNodeIds = existing.pathNodes
      .filter((link) => link.node.nodeType === "PROJECT" && !nodes.some((node) => node.id === link.nodeId))
      .map((link) => link.nodeId);

    await prisma.$transaction(async (tx) => {
      if (removedLessonNodeIds.length && !forceRemoveNodes) {
        const progressCount = await tx.userNodeProgress.count({ where: { userPath: { pathId: id }, nodeId: { in: removedLessonNodeIds } } });
        if (progressCount) {
          throw new PathConflictError(
            "Nodes with learner progress cannot be removed. Keep the stable node and revise its content.",
            "NODE_HAS_PROGRESS",
            { nodeIds: removedLessonNodeIds },
          );
        }
      }
      if (removedProjectNodeIds.length) {
        const submissionCount = await tx.projectSubmission.count({
          where: { userPath: { pathId: id }, nodeId: { in: removedProjectNodeIds } },
        });
        if (submissionCount) {
          throw new PathConflictError(
            "Project nodes that already have student submissions cannot be removed from this path.",
            "PATH_PROJECT_HAS_SUBMISSIONS",
            { nodeIds: removedProjectNodeIds },
          );
        }
      }
      if (removedNodeIds.length) {
        await tx.userProjectProgress.deleteMany({
          where: { userPath: { pathId: id }, nodeId: { in: removedNodeIds } },
        });
        await tx.userNodeProgress.deleteMany({
          where: { userPath: { pathId: id }, nodeId: { in: removedNodeIds } },
        });
      }
      await tx.path.update({ where: { id }, data: {
        ...(req.body.title === undefined ? {} : { title: String(req.body.title).trim() }),
        ...(req.body.description === undefined ? {} : { description: String(req.body.description).trim() }),
        ...(req.body.complexity === undefined ? {} : { complexity: String(req.body.complexity).trim() }),
        ...(req.body.salary === undefined ? {} : { salary: String(req.body.salary).trim() }),
        ...(Array.isArray(req.body.employers) ? { employers: req.body.employers.map(String) } : {}),
        ...(req.body.fresherDemand === undefined ? {} : { fresherDemand: Number(req.body.fresherDemand) }),
      } });
      await syncSharedPathNodes(tx, id, existing.roleId, nodes);

      if (forceRemoveNodes && removedNodeIds.length > 0) {
        const affectedUserPaths = await tx.userPath.findMany({
          where: { pathId: id },
          select: { id: true },
        });
        const nodeTypeById = new Map(nodes.map((node) => [node.id, node.nodeType]));
        for (const userPath of affectedUserPaths) {
          for (const node of nodes) {
            await tx.userNodeProgress.updateMany({
              where: { userPathId: userPath.id, nodeId: node.id },
              data: { order: node.order, nodeTitle: node.title },
            });
          }
          const remainingProgress = await tx.userNodeProgress.findMany({
            where: { userPathId: userPath.id },
            orderBy: { order: "asc" },
            select: { id: true, nodeId: true, status: true },
          });
          const hasActive = remainingProgress.some((entry) => entry.status === "ACTIVE");
          if (!hasActive) {
            const orderedRemaining = nodes
              .map((node) => remainingProgress.find((entry) => entry.nodeId === node.id))
              .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
            const nextToActivate = orderedRemaining.find(
              (entry) => entry.status === "LOCKED" && nodeTypeById.get(entry.nodeId) !== "PROJECT",
            );
            if (nextToActivate) {
              await tx.userNodeProgress.update({
                where: { id: nextToActivate.id },
                data: { status: "ACTIVE" },
              });
            }
          }
        }
      }
    });
    const updated = await prisma.path.findUnique({ where: { id }, include: { role: true, ...pathNodesInclude } });
    return res.json(updated && serializePath(updated));
  } catch (error: unknown) {
    if (error instanceof PathConflictError) return sendError(res, 409, error.message, error.code, error.details);
    if (error instanceof LearningNodeValidationError || error instanceof SharedNodeError) return sendError(res, 422, error.message, "INVALID_LEARNING_NODES");
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") return sendError(res, 409, "A path with this title already exists for the role.", "PATH_TITLE_CONFLICT");
    console.error(`Error updating path ${id}:`, error);
    return sendError(res, 500, "Error updating path.", "PATH_UPDATE_FAILED");
  }
};

export const deletePath = async (req: Request, res: Response) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (!id) return sendError(res, 400, "Invalid path ID.", "INVALID_PATH_ID");
  try { await prisma.path.delete({ where: { id } }); return res.status(204).send(); }
  catch (error: unknown) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2025") return sendError(res, 404, "Learning path not found.", "PATH_NOT_FOUND");
    console.error("Error deleting path:", error);
    return sendError(res, 500, "Error deleting path.", "PATH_DELETE_FAILED");
  }
};
