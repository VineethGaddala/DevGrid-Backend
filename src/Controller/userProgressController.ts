import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { normalizeLearningNodes } from "../services/learningNodeService";
import { syncNodeProgress } from "../services/nodeProgressService";

export const getUserPathAndProgress = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return res.status(401).json({ message: "User not authenticated.", code: "UNAUTHENTICATED", details: {} });

  try {
    res.set({ "Cache-Control": "private, no-store, max-age=0", Pragma: "no-cache" });
    const userPath = await prisma.userPath.findFirst({
      where: { userId, isActive: true },
      select: { id: true, path: true },
    });
    if (!userPath) {
      return res.status(404).json({ message: "No active learning path found.", code: "ACTIVE_PATH_NOT_FOUND", details: {} });
    }

    const nodes = normalizeLearningNodes(userPath.path.technologiesJson);
    const progress = await prisma.$transaction((tx) => syncNodeProgress(tx, userPath.id, nodes));
    const responseNodes = nodes.map((node) => ({
      ...node,
      status: progress.find((entry) => entry.nodeId === node.id)?.status ?? "LOCKED",
    }));

    return res.status(200).json({ ...userPath.path, technologiesJson: responseNodes });
  } catch (error) {
    console.error("Failed to get user path and progress:", error);
    return res.status(500).json({ message: "Could not fetch the active learning path.", code: "PATH_PROGRESS_FETCH_FAILED", details: {} });
  }
};
