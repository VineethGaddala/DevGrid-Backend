import "dotenv/config";
import { Request, Response } from 'express';
import { PrismaPg } from "@prisma/adapter-pg";
import { randomBytes } from 'crypto';
import { JwtPayload } from 'jsonwebtoken';
import { PrismaClient, User, UserState } from '../../src/generated/prisma/client';
import { generateAccessToken, generateRefreshToken, sendRefreshToken, AccessTokenPayload } from "../utils/tokenUtils";

// Augment the Express Request type to include the 'user' property
declare global {
    namespace Express {
        interface Request {
            user?: AccessTokenPayload & JwtPayload;
        }
    }
}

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
        // Use a transaction to ensure both updates succeed or fail together.
        await prisma.$transaction(async (tx) => {
            await tx.studentProfile.update({
              where: { userId: userId },
              data: { careerPath: roleTitle },
            });
            await tx.user.update({
              where: { id: userId },
              data: { state: UserState.ROLE_CHOSEN },
            });
        });

        // After the transaction, fetch the fully updated user profile to generate the new token.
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