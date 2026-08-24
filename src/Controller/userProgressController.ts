import { Request, Response } from 'express';
import { Prisma, ProgressStatus } from '../generated/prisma/client';
import { prisma } from '../lib/prisma';
import { getPeerContext, PeerUnavailableError, recordProgressPeerEffects } from '../services/peerService';
import { broadcastToRole, broadcastToUser } from '../services/sseHub';
import type { PathTechnology } from '../types/learningPath';
// import {Express} from '../types/globlaTypes'

/**
 * Get the active learning path and progress for the authenticated user.
 */
export const getUserPathAndProgress = async (req: Request, res: Response) => {
    const userId = req.user?.sub;
    if (!userId) {
        return res.status(401).json({ message: 'User not authenticated.' });
    }

    try {
        res.set({
            'Cache-Control': 'private, no-store, max-age=0',
            Pragma: 'no-cache',
        });
        const userPath = await prisma.userPath.findFirst({
            where: {
                userId: userId,
                isActive: true,
            },
            select: {
                id: true,
                path: true,
                technologies: {
                    orderBy: {
                        order: 'asc',
                    },
                    select: {
                        technologyName: true,
                        status: true,
                    },
                },
            },
        });


        if (!userPath) {
            return res.status(404).json({ message: "No active learning path found for the user." });
        }

        const masterPath = userPath.path;
        const masterTechnologies = Array.isArray(masterPath.technologiesJson)
            ? masterPath.technologiesJson as unknown as PathTechnology[]
            : [];

        let userProgress = userPath.technologies;

        if (!userProgress.length && masterTechnologies.length) {
            userProgress = await prisma.$transaction(async (tx) => {
                for (let i = 0; i < masterTechnologies.length; i++) {
                    const tech = masterTechnologies[i];
                    if (!tech) continue;

                    await tx.userTechnologyProgress.create({
                        data: {
                            userPathId: userPath.id,
                            technologyName: tech.name,
                            order: tech.order ?? i,
                            status: i === 0 ? ProgressStatus.ACTIVE : ProgressStatus.LOCKED,
                        },
                    });
                }
                return tx.userTechnologyProgress.findMany({
                    where: { userPathId: userPath.id },
                    orderBy: { order: 'asc' },
                    select: {
                        technologyName: true,
                        status: true,
                    },
                });
            });
        }

        // Combine master path data with user's progress status
        const responseData = {
            ...masterPath,
            technologiesJson: masterTechnologies.map((tech) => {
                const progress = userProgress.find((item) => item.technologyName.toLowerCase() === tech.name.toLowerCase());
                return {
                    ...tech,
                    status: progress ? progress.status : 'LOCKED', // Fallback to LOCKED
                };
            }).sort((a, b) => a.order - b.order),
        };

        res.status(200).json(responseData);

    } catch (error) {
        console.error("Failed to get user path and progress:", error);
        res.status(500).json({ message: 'Internal server error while fetching user path.' });
    }
};

/**
 * Update user's progress. Mark a technology as completed and activate the next one.
 */
export const updateUserProgress = async (req: Request, res: Response) => {
    const userId = req.user?.sub;
    const { technologyName } = req.body;

    if (!userId) {
        return res.status(401).json({ message: 'User not authenticated.' });
    }
    if (!technologyName) {
        return res.status(400).json({ message: 'Technology name is required.' });
    }

    try {
        // Find the active user path
        const activeUserPath = await prisma.userPath.findFirst({
            where: { userId, isActive: true },
            select: {
                id: true,
                technologies: {
                    select: {
                        id: true,
                        technologyName: true,
                        order: true,
                        status: true,
                    },
                },
                path: { select: { roleId: true } },
            },
        });

        if (!activeUserPath) {
            return res.status(404).json({ message: 'No active path found for the user.' });
        }

        // Find the technology to mark as completed
        const currentTechProgress = activeUserPath.technologies.find(
            (technology) => technology.technologyName.toLowerCase() === technologyName.toLowerCase()
                && technology.status === 'ACTIVE'
        );

        if (!currentTechProgress) {
            // This might happen if they try to complete a non-active or already completed step.
            // We can just send a success response to not block the user.
            return res.status(200).json({
                message: 'Technology not active or already completed.',
                updated: false,
            });
        }

        // Find the next technology in the sequence
        const nextTechProgress = await prisma.userTechnologyProgress.findFirst({
            where: {
                userPathId: activeUserPath.id,
                order: currentTechProgress.order + 1,
            },
            select: { id: true, technologyName: true },
        });

        let peerContext: Awaited<ReturnType<typeof getPeerContext>> | null = null;
        try {
            peerContext = await getPeerContext(prisma, userId);
        } catch (error) {
            if (!(error instanceof PeerUnavailableError)) {
                console.error('Could not resolve the learner peer community:', error);
            }
        }

        const completedBefore = activeUserPath.technologies.filter((technology) => technology.status === 'COMPLETED').length;
        const total = activeUserPath.technologies.length;

        // Use a transaction to ensure progress, the activity feed, and notification jobs stay consistent.
        const peerResult = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
            // 1. Mark current technology as COMPLETED
            await tx.userTechnologyProgress.update({
                where: { id: currentTechProgress.id },
                data: { status: 'COMPLETED', completedAt: new Date() },
            });

            // 2. If there's a next technology, mark it as ACTIVE
            if (nextTechProgress) {
                await tx.userTechnologyProgress.update({
                    where: { id: nextTechProgress.id },
                    data: { status: 'ACTIVE' },
                });
            }

            if (peerContext) {
                return recordProgressPeerEffects(
                    tx,
                    peerContext,
                    currentTechProgress.id,
                    currentTechProgress.technologyName,
                    completedBefore,
                    total,
                );
            }
            return null;
        });

        if (peerResult) {
            broadcastToRole(activeUserPath.path.roleId, 'feed.created', { activityId: peerResult.activity.id });
            broadcastToRole(activeUserPath.path.roleId, 'leaderboard.updated', { userId });
            if (peerResult.becameAlumni) {
                broadcastToRole(activeUserPath.path.roleId, 'alumni.updated', {
                    userId,
                    pathId: peerContext?.activePath.pathId,
                    completedAt: new Date().toISOString(),
                });
            }
            if (peerResult.milestone) {
                broadcastToUser(userId, 'notification.created', {
                    notificationId: peerResult.learnerNotificationId,
                    isPersonal: true,
                });
                for (const peerNotification of peerResult.peerNotifications) {
                    broadcastToUser(peerNotification.userId, 'notification.created', {
                        notificationId: peerNotification.notificationId,
                    });
                }
            }
        }

        res.status(200).json({
            message: 'Progress updated successfully.',
            updated: true,
            completedTechnology: currentTechProgress.technologyName,
            nextTechnology: nextTechProgress?.technologyName ?? null,
            peerActivity: peerResult
                ? { percentAfter: peerResult.percentAfter, milestone: peerResult.milestone, becameAlumni: peerResult.becameAlumni }
                : null,
        });

    } catch (error) {
        console.error("Failed to update user progress:", error);
        res.status(500).json({ message: 'Internal server error while updating progress.' });
    }
};
