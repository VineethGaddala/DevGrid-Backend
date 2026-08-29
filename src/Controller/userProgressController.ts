import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { normalizeLearningNodes } from "../services/learningNodeService";
import { syncNodeProgress } from "../services/nodeProgressService";
import { UserState } from "../generated/prisma/client";
import { randomBytes } from "crypto";
import { generateAccessToken } from "../utils/tokenUtils";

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

export const completeOnboarding = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return res.status(401).json({ message: "User not authenticated." });

  try {
    const existingUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { state: true },
    });
    if (!existingUser) return res.status(404).json({ message: "User not found." });
    if (existingUser.state === UserState.NEW_USER) {
      return res.status(400).json({ message: "Choose a role before opening a learning path." });
    }

    const user = await prisma.user.update({
      where: { id: userId },
      data: existingUser.state === UserState.ROLE_CHOSEN
        ? { state: UserState.ONBOARDING_COMPLETED }
        : {},
      include: { studentProfile: true },
    });

    return res.status(200).json({
      accessToken: generateAccessToken(user, randomBytes(16).toString("hex")),
      state: user.state,
    });
  } catch (error) {
    console.error("Failed to complete onboarding:", error);
    return res.status(500).json({ message: "Could not complete onboarding." });
  }
};
