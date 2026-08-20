import { Request, Response } from 'express';
import prisma from '../utils/prisma';
import { AuthenticatedRequest } from '../middlewares/authMiddleware';

export const getAllRoles = async (req: Request, res: Response) => {
    try {
        const roles = await prisma.role.findMany({
            where: { availability: true }
        });
        res.status(200).json(roles);
    } catch (error) {
        console.error("Failed to get roles:", error);
        res.status(500).json({ message: 'Internal server error' });
    }
};

export const getRoleById = async (req: Request, res: Response) => {
    try {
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
