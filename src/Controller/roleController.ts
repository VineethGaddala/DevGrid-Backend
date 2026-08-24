import "dotenv/config";
import { Request, Response } from 'express';
import { randomBytes } from 'crypto';
import { UserState, ProgressStatus } from '../generated/prisma/client';
import { generateAccessToken } from "../utils/tokenUtils";
import { prisma } from "../lib/prisma";

export const selectRole = async (req: Request, res: Response) => {
    const { pathId } = req.body;
    const userId = req.user?.sub;

    if (!pathId || typeof pathId !== 'string') return res.status(400).json({ message: 'Path ID is required.' });

    if (!userId) return res.status(401).json({ message: 'User not authenticated.' });


    try {
        const path = await prisma.path.findUnique({
            where: { id: pathId },
            select: {
                id: true,
                title: true,
                roleId: true,
                technologiesJson: true,
                role: { select: { title: true } },
            },
        });

        if (!path) {
            return res.status(404).json({ message: 'Learning path not found.' });
        }

        const technologies = Array.isArray(path.technologiesJson)
            ? path.technologiesJson.filter((technology): technology is { name: string; order?: number } =>
                Boolean(
                    technology
                    && typeof technology === 'object'
                    && 'name' in technology
                    && typeof technology.name === 'string'
                    && technology.name.trim(),
                ),
            )
            : [];
        if (!technologies.length) {
            return res.status(400).json({ message: 'This learning path does not contain any technologies yet.' });
        }

        await prisma.$transaction(async (tx) => {
            const previousActivePath = await tx.userPath.findFirst({
                where: { userId, isActive: true },
                select: { pathId: true },
            });
            await tx.studentProfile.update({
                where: { userId: userId },
                data: { careerPath: path.title },
            });
            await tx.user.update({
                where: { id: userId },
                data: { state: UserState.ROLE_CHOSEN },
            });

            await tx.userPath.updateMany({
                where: { userId, isActive: true },
                data: { isActive: false },
            });

            const existingUserPath = await tx.userPath.findUnique({
                where: { userId_pathId: { userId, pathId: path.id } },
                select: { id: true },
            });

            const selectedUserPath = existingUserPath
                ? await tx.userPath.update({
                    where: { id: existingUserPath.id },
                    data: { isActive: true },
                    select: { id: true, updatedAt: true },
                })
                : await tx.userPath.create({
                    data: { userId, pathId: path.id, isActive: true },
                    select: { id: true, updatedAt: true },
                });

            const progressCount = existingUserPath
                ? await tx.userTechnologyProgress.count({ where: { userPathId: selectedUserPath.id } })
                : 0;

            if (!existingUserPath || progressCount === 0) {
                for (let i = 0; i < technologies.length; i++) {
                    const tech = technologies[i];
                    if (!tech) continue;
                    const order = typeof tech.order === 'number' ? tech.order : i;
                    await tx.userTechnologyProgress.create({
                        data: {
                            userPathId: selectedUserPath.id,
                            technologyName: tech.name,
                            order,
                            status: i === 0 ? ProgressStatus.ACTIVE : ProgressStatus.LOCKED,
                        },
                    });
                }
            }

            if (previousActivePath && previousActivePath.pathId !== path.id) {
                await tx.competitionActivity.create({
                    data: {
                        roleId: path.roleId,
                        actorId: userId,
                        type: "PATH_CHANGED",
                        dedupeKey: `user-path:${selectedUserPath.id}:activated:${selectedUserPath.updatedAt.toISOString()}`,
                    },
                    select: { id: true },
                });
            }
        });

        const updatedUserWithProfile = await prisma.user.findUnique({
            where: { id: userId },
            select: {
                id: true,
                email: true,
                passwordHash: true,
                role: true,
                isVerified: true,
                isActive: true,
                lastLoginAt: true,
                createdAt: true,
                updatedAt: true,
                state: true,
                studentProfile: true,
            },
        });

        if (!updatedUserWithProfile) return res.status(404).json({ message: 'User not found after update.' });

        const sessionId = randomBytes(16).toString('hex');

        const accessToken = generateAccessToken(updatedUserWithProfile, sessionId);
        return res.status(200).json({
            message: 'Learning path selected successfully.',
            accessToken,
            selection: { pathId: path.id, pathTitle: path.title, roleId: path.roleId, roleTitle: path.role.title },
        });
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
