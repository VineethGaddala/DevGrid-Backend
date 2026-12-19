import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { calculateProgress, getRolePeerData, presentPeerUser } from "../services/peerService";
import type { PeerSummary } from "../types/profile";

export const getMyProfile = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) return res.status(401).json({ message: "User not authenticated." });

  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        role: true,
        state: true,
        createdAt: true,
        githubId: true,
        githubLogin: true,
        githubAvatarUrl: true,
        githubConnectedAt: true,
        studentProfile: {
          select: {
            firstName: true,
            lastName: true,
            username: true,
            avatarUrl: true,
            collegeName: true,
            degree: true,
            branch: true,
            graduationYear: true,
            bio: true,
          },
        },
        userPaths: {
          where: { isActive: true },
          orderBy: { updatedAt: "desc" },
          take: 1,
          select: {
            createdAt: true,
            path: {
              select: {
                id: true,
                title: true,
                role: { select: { id: true, title: true } },
              },
            },
            nodes: {
              orderBy: { order: "asc" },
              select: {
                nodeTitle: true,
                status: true,
                completedAt: true,
                order: true,
                isProgressionRequirement: true,
              },
            },
            projectProgress: {
              where: { project: { status: "PUBLISHED" } },
              select: {
                status: true,
                project: { select: { title: true } },
              },
            },
          },
        },
        competitionActivities: {
          select: { _count: { select: { cheers: true } } },
        },
        _count: { select: { cheersSent: true } },
      },
    });

    if (!user) return res.status(404).json({ message: "Profile not found." });

    const activePath = user.userPaths[0] ?? null;
    const progress = activePath ? calculateProgress(activePath.nodes) : null;
    const projectTotal = activePath?.projectProgress.length ?? 0;
    const projectApproved = activePath?.projectProgress.filter((item) => item.status === "APPROVED").length ?? 0;
    const activeProject = activePath?.projectProgress.find((item) =>
      item.status !== "LOCKED" && item.status !== "APPROVED"
    ) ?? null;
    const completedTechnologies = activePath
      ? activePath.nodes
          .filter((technology) => technology.status === "COMPLETED")
          .map((technology) => ({
            name: technology.nodeTitle,
            completedAt: technology.completedAt,
            order: technology.order,
          }))
      : [];
    const currentTechnology = activePath?.nodes.find(
      (technology) => technology.status === "ACTIVE",
    ) ?? null;

    let peerSummary: PeerSummary | null = null;

    if (activePath) {
      const peers = await getRolePeerData(prisma, activePath.path.role.id);
      const standing = peers.learners.find((learner) => learner.id === user.id) ?? null;
      const alumnus = peers.alumni.find((learner) => learner.id === user.id) ?? null;
      peerSummary = {
        status: alumnus ? "ALUMNI" : "LEARNER",
        rank: standing?.rank ?? null,
        learnerCount: peers.learners.length,
        alumniCount: peers.alumni.length,
        completedPaths: alumnus?.completedPaths ?? [],
      };
    }

    const identity = presentPeerUser(user);
    return res.json({
      profile: {
        id: user.id,
        displayName: identity.displayName,
        email: user.email,
        role: user.role,
        state: user.state,
        joinedAt: user.createdAt,
        firstName: user.studentProfile?.firstName ?? "",
        lastName: user.studentProfile?.lastName ?? null,
        username: user.studentProfile?.username ?? null,
        avatarUrl: identity.avatarUrl,
        collegeName: user.studentProfile?.collegeName ?? null,
        degree: user.studentProfile?.degree ?? null,
        branch: user.studentProfile?.branch ?? null,
        graduationYear: user.studentProfile?.graduationYear ?? null,
        bio: user.studentProfile?.bio ?? null,
      },
      github: {
        connected: Boolean(user.githubId && user.githubLogin),
        id: user.githubId ?? null,
        login: user.githubLogin ?? null,
        avatarUrl: user.githubAvatarUrl ?? null,
        connectedAt: user.githubConnectedAt ?? null,
      },
      learning: activePath && progress
        ? {
            role: activePath.path.role,
            path: { id: activePath.path.id, title: activePath.path.title },
            startedAt: activePath.createdAt,
            completed: progress.completed,
            total: progress.total,
            percentage: progress.percentage,
            currentTechnology: currentTechnology?.nodeTitle ?? null,
            completedTechnologies,
            projects: {
              approved: projectApproved,
              total: projectTotal,
              activeProjectTitle: activeProject?.project.title ?? null,
            },
          }
        : null,
      community: peerSummary
        ? {
            ...peerSummary,
            cheersReceived: user.competitionActivities.reduce(
              (total, activity) => total + activity._count.cheers,
              0,
            ),
            cheersSent: user._count.cheersSent,
          }
        : null,
    });
  } catch (error) {
    console.error("Could not load user profile:", error);
    return res.status(500).json({ message: "Could not load your profile." });
  }
};
