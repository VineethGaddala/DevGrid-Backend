import { Request, Response } from 'express';
import { verifyAccessToken } from '../middlewares/authMiddleware';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, Prisma, ProgressStatus } from '../../src/generated/prisma/client';
// import {Express} from '../types/globlaTypes'

interface Technology {
    icon: string;
    name: string;
    order: number;
    resources: any[]; // Define a proper type if you have one
}

interface UserTechnologyProgress {
    id: string;
    userPathId: string;
    technologyName: string;
    order: number;
    status: 'LOCKED' | 'ACTIVE' | 'COMPLETED';
}
interface Resources{
    title: string;
    url: string;
    type: "ARTICLE" | "VIDEO" ;
}

interface TechnologiesJSON {
    order: number;
    name: string;
    icon: string;
    resources: Resources[];
}

const connectionString = process.env.DATABASE_URL;

const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString,
  }),
});

/**
 * Get the active learning path and progress for the authenticated user.
 */
export const getUserPathAndProgress = async (req: Request, res: Response) => {
    const userId = req.user?.sub;
    if (!userId) {
        return res.status(401).json({ message: 'User not authenticated.' });
    }

    try {
        const userPath = await prisma.userPath.findFirst({
            where: {
                userId: userId,
                isActive: true,
            },
            include: {
                path: true, // Include the master Path data
                technologies: { // Include the user's specific progress
                    orderBy: {
                        order: 'asc',
                    },
                },
            },
        });


        if (!userPath) {
            return res.status(404).json({ message: "No active learning path found for the user." });
        }

        const masterPath = userPath.path;
        const masterTechnologies = masterPath.technologiesJson as unknown as TechnologiesJSON[];
        console.log("DEBUG: masterTechnologies", masterTechnologies);

        let userProgress = userPath.technologies;
        console.log("DEBUG: userProgress", userProgress);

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
                });
            });
        }

        // Combine master path data with user's progress status
        const responseData = {
            ...masterPath,
            technologiesJson: masterTechnologies.map((tech: Technology) => {
                const progress = userProgress.find((p: UserTechnologyProgress) => p.technologyName.toLowerCase() === tech.name.toLowerCase());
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
            include: { technologies: true },
        });

        if (!activeUserPath) {
            return res.status(404).json({ message: 'No active path found for the user.' });
        }

        // Find the technology to mark as completed
        const currentTechProgress = activeUserPath.technologies.find(
            (t: UserTechnologyProgress) => t.technologyName.toLowerCase() === technologyName.toLowerCase() && t.status === 'ACTIVE'
        );

        if (!currentTechProgress) {
            // This might happen if they try to complete a non-active or already completed step.
            // We can just send a success response to not block the user.
            return res.status(200).json({ message: 'Technology not active or already completed.' });
        }

        // Find the next technology in the sequence
        const nextTechProgress = await prisma.userTechnologyProgress.findFirst({
            where: {
                userPathId: activeUserPath.id,
                order: currentTechProgress.order + 1,
            },
        });

        // Use a transaction to ensure both updates succeed or fail together
        await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
            // 1. Mark current technology as COMPLETED
            await tx.userTechnologyProgress.update({
                where: { id: currentTechProgress.id },
                data: { status: 'COMPLETED' },
            });

            // 2. If there's a next technology, mark it as ACTIVE
            if (nextTechProgress) {
                await tx.userTechnologyProgress.update({
                    where: { id: nextTechProgress.id },
                    data: { status: 'ACTIVE' },
                });
            }
        });

        res.status(200).json({ message: 'Progress updated successfully.' });

    } catch (error) {
        console.error("Failed to update user progress:", error);
        res.status(500).json({ message: 'Internal server error while updating progress.' });
    }
};