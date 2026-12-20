import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { pathNodesInclude, toLearningNodes } from "../services/pathNodeLibraryService";
import { loadOrSyncUserPathProgress } from "../services/projectProgressionService";
import { UserState } from "../generated/prisma/client";
import { generateAccessToken } from "../utils/tokenUtils";

export const getUserPathAndProgress = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return res.status(401).json({ message: "User not authenticated.", code: "UNAUTHENTICATED", details: {} });

  try {
    res.set({ "Cache-Control": "private, no-store, max-age=0", Pragma: "no-cache" });
    const userPath = await prisma.userPath.findFirst({
      where: { userId, isActive: true },
      select: { id: true, path: { include: pathNodesInclude } },
    });
    if (!userPath) {
      return res.status(404).json({ message: "No active learning path found.", code: "ACTIVE_PATH_NOT_FOUND", details: {} });
    }

    const { pathNodes, ...pathDetails } = userPath.path;
    const nodes = toLearningNodes(pathNodes);
    const { nodeProgress: progress, items: projects } = await loadOrSyncUserPathProgress(
      userPath.id,
      pathDetails.id,
      nodes,
    );
    const projectByNodeId = new Map(projects.map((entry) => [entry.nodeId, entry]));
    const responseNodes = nodes.map((node) => {
      const nodeProg = progress.find((entry) => entry.nodeId === node.id);
      const projectEntry = node.nodeType === "PROJECT" ? projectByNodeId.get(node.id) : undefined;
      return {
        ...node,
        status: nodeProg?.status ?? "LOCKED",
        ...(node.nodeType === "PROJECT" && projectEntry
          ? {
              projectStage: projectEntry.project.stage,
              projectMode: projectEntry.project.mode,
              projectStatus: projectEntry.status,
              description: projectEntry.project.description,
              isAiReviewPilot: projectEntry.project.isAiReviewPilot,
              requiresAutomatedTests: projectEntry.project.requiresAutomatedTests,
              requiresGitHubActionsEvidence: projectEntry.project.requiresGitHubActionsEvidence,
              approvedAt: projectEntry.approvedAt,
              latestSubmission: projectEntry.latestSubmission,
            }
          : {}),
      };
    });

    return res.status(200).json({
      ...pathDetails,
      technologiesJson: responseNodes,
      projects: projects.map((entry) => ({
        nodeId: entry.nodeId,
        projectId: entry.project.id,
        slug: entry.project.slug,
        title: entry.project.title,
        description: entry.project.description,
        stage: entry.project.stage,
        mode: entry.project.mode,
        order: entry.order,
        isProgressionRequirement: entry.isProgressionRequirement,
        isAiReviewPilot: entry.project.isAiReviewPilot,
        requiresAutomatedTests: entry.project.requiresAutomatedTests,
        requiresGitHubActionsEvidence: entry.project.requiresGitHubActionsEvidence,
        status: entry.status,
        unlocked: entry.unlocked,
        approvedAt: entry.approvedAt,
        latestSubmission: entry.latestSubmission,
      })),
    });
  } catch (error) {
    console.error("Failed to get user path and progress:", error);
    return res.status(500).json({ message: "Could not fetch the active learning path.", code: "PATH_PROGRESS_FETCH_FAILED", details: {} });
  }
};

export const completeOnboarding = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  const sessionId = req.user?.sid;
  if (!userId || !sessionId) return res.status(401).json({ message: "User not authenticated." });

  try {
    const existingUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { state: true, isActive: true },
    });
    if (!existingUser) return res.status(404).json({ message: "User not found." });
    if (!existingUser.isActive) return res.status(403).json({ message: "Account is deactivated." });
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
      accessToken: generateAccessToken(user, sessionId),
      state: user.state,
    });
  } catch (error) {
    console.error("Failed to complete onboarding:", error);
    return res.status(500).json({ message: "Could not complete onboarding." });
  }
};
