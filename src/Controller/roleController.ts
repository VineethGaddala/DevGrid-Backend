import "dotenv/config";
import { Request, Response } from 'express';
import { PrismaPg } from "@prisma/adapter-pg";
import { randomBytes } from 'crypto';
import { JwtPayload } from 'jsonwebtoken';
import { PrismaClient, UserState, ProgressStatus } from '../../src/generated/prisma/client';
import { generateAccessToken, generateRefreshToken, sendRefreshToken, AccessTokenPayload } from "../utils/tokenUtils";



const connectionString = process.env.DATABASE_URL;

const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString,
  }),
});

export const selectRole = async (req: Request, res: Response) => {
    const { roleTitle } = req.body;
    const userId = req.user?.sub;

    if (!roleTitle) return res.status(400).json({ message: 'Role title is required.' });

    if (!userId) return res.status(401).json({ message: 'User not authenticated.' });


    try {
        const path = await prisma.path.findFirst({
            where: { title: roleTitle },
        });

        if (!path) {
            return res.status(404).json({ message: 'Learning path not found.' });
        }

        await prisma.$transaction(async (tx) => {
            await tx.studentProfile.update({
                where: { userId: userId },
                data: { careerPath: roleTitle },
            });
            await tx.user.update({
                where: { id: userId },
                data: { state: UserState.ROLE_CHOSEN },
            });

            await tx.userPath.updateMany({
                where: { userId, isActive: true },
                data: { isActive: false },
            });

            const newUserPath = await tx.userPath.create({
                data: {
                    userId,
                    pathId: path.id,
                    isActive: true,
                },
            });

            const technologies = (path.technologiesJson as any).technologies || [];
            for (let i = 0; i < technologies.length; i++) {
                const tech = technologies[i];
                await tx.userTechnologyProgress.create({
                    data: {
                        userPathId: newUserPath.id,
                        technologyName: tech.name,
                        order: tech.order ?? i,
                        status: i === 0 ? ProgressStatus.ACTIVE : ProgressStatus.LOCKED,
                    },
                });
            }
        });

        const updatedUserWithProfile = await prisma.user.findUnique({
            where: { id: userId },
            include: { studentProfile: true },
        });

        if (!updatedUserWithProfile) return res.status(404).json({ message: 'User not found after update.' });

        const sessionId = randomBytes(16).toString('hex');

        const accessToken = generateAccessToken(updatedUserWithProfile, sessionId);
        const refreshToken = generateRefreshToken(updatedUserWithProfile, sessionId);

        sendRefreshToken(res, refreshToken);
        return res.status(200).json({ message: 'Role selected successfully.', accessToken });
    } catch (error) {
        console.error('Error selecting role:', error);
        return res.status(500).json({ message: 'An error occurred while selecting the role.' });
    }
};


export const getAllRoles = async (req: Request, res: Response) => {
    try {
        const roles = await prisma.role.findMany({
            // where: { availability: true },
            orderBy: { createdAt: 'asc' },
        });

        const rolesWithPath = roles.map((role) => {
            return {
                id: role.id,
                title: role.title,
                description: role.description,
                imageUrl: role.imageUrl ?? '',
                techStack: role.techStack,
                availability: role.availability,
            };
        });

        res.status(200).json(rolesWithPath);
    } catch (error) {
        console.error("Failed to get roles:", error);
        res.status(500).json({ message: 'Internal server error' });
    }
};

export const getRoleById = async (req: Request, res: Response) => {
    try {

        if(typeof req.params.id !== 'string') return res.status(404).json({ message: 'invalid id' });

        const role = await prisma.role.findUnique({
            where: { id: req.params.id }
        });
        if (!role) {
            return res.status(404).json({ message: 'Role not found' });
        }
        res.status(200).json(role);
    } catch (error) {
        console.error("Failed to get role by ID:", error);
        res.status(500).json({ message: 'Internal server error' });
    }
};
