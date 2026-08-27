import { Request, Response } from "express";
import { Prisma } from "../../generated/prisma/client";
import { prisma } from "../../lib/prisma";
import {
  LearningNodeValidationError,
  normalizeLearningNodes,
} from "../../services/learningNodeService";
import { syncNodeProgress } from "../../services/nodeProgressService";

const inputJson = (value: unknown) => value as Prisma.InputJsonValue;

const sendError = (res: Response, status: number, message: string, code: string, details: unknown = {}) =>
  res.status(status).json({ message, code, details });

const normalizePathNodes = (value: unknown, existing?: unknown) =>
  normalizeLearningNodes(value, existing);

export const getAllPaths = async (_req: Request, res: Response) => {
  try {
    const paths = await prisma.path.findMany({ include: { role: true } });
    res.json(paths.map((path) => ({
      ...path,
      technologiesJson: normalizePathNodes(path.technologiesJson),
    })));
  } catch (error) {
    console.error("Error fetching paths:", error);
    sendError(res, 500, "Error fetching paths.", "PATH_FETCH_FAILED");
  }
};

export const getPathById = async (req: Request, res: Response) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (!id) return sendError(res, 400, "Invalid path ID.", "INVALID_PATH_ID");
  try {
    const path = await prisma.path.findUnique({ where: { id }, include: { role: true } });
    if (!path) return sendError(res, 404, "Learning path not found.", "PATH_NOT_FOUND");
    return res.json({ ...path, technologiesJson: normalizePathNodes(path.technologiesJson) });
  } catch (error) {
    console.error(`Error fetching path ${id}:`, error);
    return sendError(res, 500, "Error fetching path.", "PATH_FETCH_FAILED");
  }
};

export const getPathByTitle = async (req: Request, res: Response) => {
  const title = typeof req.params.title === "string" ? decodeURIComponent(req.params.title) : "";
  if (!title) return sendError(res, 400, "Path title must be provided.", "INVALID_PATH_TITLE");
  try {
    const path = await prisma.path.findFirst({ where: { title } });
    if (!path) return sendError(res, 404, "Learning path not found.", "PATH_NOT_FOUND");
    return res.json({ ...path, technologiesJson: normalizePathNodes(path.technologiesJson) });
  } catch (error) {
    console.error(`Error fetching path by title ${title}:`, error);
    return sendError(res, 500, "Error fetching path.", "PATH_FETCH_FAILED");
  }
};

export const createPath = async (req: Request, res: Response) => {
  const { title, description, complexity, salary, employers, fresherDemand, roleId, technologiesJson } = req.body;
  if (!title || !description || !complexity || !salary || !roleId || !Array.isArray(technologiesJson)) {
    return sendError(res, 400, "All required path fields must be provided.", "INVALID_PATH");
  }
  if (fresherDemand !== undefined && (!Number.isInteger(Number(fresherDemand)) || Number(fresherDemand) < 0 || Number(fresherDemand) > 100)) {
    return sendError(res, 400, "Fresher demand must be a whole number from 0 to 100.", "INVALID_FRESHER_DEMAND");
  }
  try {
    const nodes = normalizePathNodes(technologiesJson);
    const pathData: Prisma.PathUncheckedCreateInput = {
      title: String(title).trim(),
      description: String(description).trim(),
      complexity: String(complexity).trim(),
      salary: String(salary).trim(),
      employers: Array.isArray(employers) ? employers.map(String) : [],
      roleId: String(roleId),
      technologiesJson: inputJson(nodes),
      ...(fresherDemand === undefined ? {} : { fresherDemand: Number(fresherDemand) }),
    };
    const path = await prisma.path.create({
      data: pathData,
    });
    return res.status(201).json(path);
  } catch (error: unknown) {
    if (error instanceof LearningNodeValidationError) {
      return sendError(res, 422, error.message, "INVALID_LEARNING_NODES");
    }
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return sendError(res, 409, "A path with this title already exists for the role.", "PATH_TITLE_CONFLICT");
    }
    console.error("Error creating path:", error);
    return sendError(res, 500, "Error creating path.", "PATH_CREATE_FAILED");
  }
};

export const updatePath = async (req: Request, res: Response) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (!id) return sendError(res, 400, "Invalid path ID.", "INVALID_PATH_ID");
  if (req.body.fresherDemand !== undefined && (!Number.isInteger(Number(req.body.fresherDemand)) || Number(req.body.fresherDemand) < 0 || Number(req.body.fresherDemand) > 100)) {
    return sendError(res, 400, "Fresher demand must be a whole number from 0 to 100.", "INVALID_FRESHER_DEMAND");
  }

  try {
    const existingPath = await prisma.path.findUnique({
      where: { id },
      include: {
        resourceAssessments: true,
        userPaths: { select: { id: true } },
      },
    });
    if (!existingPath) return sendError(res, 404, "Learning path not found.", "PATH_NOT_FOUND");

    const nodes = req.body.technologiesJson === undefined
      ? normalizePathNodes(existingPath.technologiesJson)
      : normalizePathNodes(req.body.technologiesJson, existingPath.technologiesJson);
    const previousNodes = normalizePathNodes(existingPath.technologiesJson);
    const removedNodeIds = previousNodes.filter((node) => !nodes.some((candidate) => candidate.id === node.id)).map((node) => node.id);
    if (removedNodeIds.length) {
      const progressCount = await prisma.userNodeProgress.count({ where: { nodeId: { in: removedNodeIds }, userPath: { pathId: id } } });
      if (progressCount) {
        return sendError(
          res,
          409,
          "Nodes with learner progress cannot be removed. Keep the stable node and revise its content.",
          "NODE_HAS_PROGRESS",
          { nodeIds: removedNodeIds },
        );
      }
    }

    const updatedPath = await prisma.$transaction(async (tx) => {
      const pathData: Prisma.PathUncheckedUpdateInput = {
        ...(req.body.title === undefined ? {} : { title: String(req.body.title).trim() }),
        ...(req.body.description === undefined ? {} : { description: String(req.body.description).trim() }),
        ...(req.body.complexity === undefined ? {} : { complexity: String(req.body.complexity).trim() }),
        ...(req.body.salary === undefined ? {} : { salary: String(req.body.salary).trim() }),
        ...(Array.isArray(req.body.employers) ? { employers: req.body.employers.map(String) } : {}),
        ...(req.body.roleId === undefined ? {} : { roleId: String(req.body.roleId) }),
        ...(req.body.fresherDemand === undefined ? {} : { fresherDemand: Number(req.body.fresherDemand) }),
        technologiesJson: inputJson(nodes),
      };
      const path = await tx.path.update({
        where: { id },
        data: pathData,
      });

      for (const userPath of existingPath.userPaths) {
        await syncNodeProgress(tx, userPath.id, nodes);
      }

      for (const assessment of existingPath.resourceAssessments) {
        const node = nodes.find((candidate) => candidate.id === assessment.nodeId);
        const resource = node?.resources.find((candidate) => candidate.id === assessment.resourceId);
        if (!node || !resource || resource.type !== "VIDEO") {
          await tx.resourceAssessment.update({
            where: { id: assessment.id },
            data: { status: "ARCHIVED", publishedAt: null, publishedById: null },
          });
          await tx.assessmentAttempt.updateMany({
            where: { resourceAssessmentId: assessment.id, status: "IN_PROGRESS" },
            data: { status: "INVALIDATED" },
          });
          continue;
        }
        const technologiesChanged = node.technologies.length !== assessment.nodeTechnologies.length
          || node.technologies.some((technology, index) => technology !== assessment.nodeTechnologies[index]);
        if (resource.url !== assessment.resourceUrlSnapshot || technologiesChanged) {
          await tx.resourceAssessment.update({
            where: { id: assessment.id },
            data: {
              resourceUrlSnapshot: resource.url,
              nodeTechnologies: node.technologies,
              status: "DRAFT",
              publishedAt: null,
              publishedById: null,
              generationError: "The source URL or node technologies changed; transcript and bank review are required.",
            },
          });
          await tx.assessmentAttempt.updateMany({
            where: { resourceAssessmentId: assessment.id, status: "IN_PROGRESS" },
            data: { status: "INVALIDATED" },
          });
        }
      }
      return path;
    });
    return res.json({ ...updatedPath, technologiesJson: nodes });
  } catch (error: unknown) {
    if (error instanceof LearningNodeValidationError) {
      return sendError(res, 422, error.message, "INVALID_LEARNING_NODES");
    }
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return sendError(res, 409, "A path with this title already exists for the role.", "PATH_TITLE_CONFLICT");
    }
    console.error(`Error updating path ${id}:`, error);
    return sendError(res, 500, "Error updating path.", "PATH_UPDATE_FAILED");
  }
};

export const deletePath = async (req: Request, res: Response) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (!id) return sendError(res, 400, "Invalid path ID.", "INVALID_PATH_ID");
  try {
    await prisma.path.delete({ where: { id } });
    return res.status(204).send();
  } catch (error: unknown) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2025") {
      return sendError(res, 404, "Learning path not found.", "PATH_NOT_FOUND");
    }
    console.error(`Error deleting path ${id}:`, error);
    return sendError(res, 500, "Error deleting path.", "PATH_DELETE_FAILED");
  }
};
