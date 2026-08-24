import "dotenv/config";
import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt, { JwtPayload } from 'jsonwebtoken';
import { PrismaClient, UserRole } from '../generated/prisma/client';
import { randomBytes } from 'crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  generateAccessToken,
  generateRefreshToken,
  sendRefreshToken,
  clearRefreshToken,
} from '../utils/tokenUtils';

const connectionString = process.env.DATABASE_URL;

const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString,
  }),
});

export const signup = async (req: Request, res: Response) => {
  const { fullName, email, password, adminKey } = req.body;
  console.log(adminKey);
  const ADMIN_REGISTRATION_KEY = process.env.ADMIN_REGISTRATION_KEY;

  if (!fullName || !email || !password) {
    return res.status(400).json({ message: 'All fields are required.' });
  }

  // Check if user already exists
  try {
    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      return res.status(409).json({ message: 'User with this email already exists.' });
    }
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    let role: UserRole = 'STUDENT';
    // If an adminKey is provided, validate it
    if (adminKey) {
      if (ADMIN_REGISTRATION_KEY && adminKey === ADMIN_REGISTRATION_KEY) {
        role = 'ADMIN';
      } else {
        // If the key is provided but incorrect, reject the signup
        return res.status(403).json({ message: 'Invalid Admin Key.' });
      }
    }

    const newUser = await prisma.user.create({
      data: {
        email,
        passwordHash,
        role,
        studentProfile: {
          create: {
            firstName: fullName.split(' ')[0],
            lastName: fullName.split(' ').slice(1).join(' ') || null,
          },
        },
      },
    });

    const sessionId = randomBytes(16).toString('hex');

    // Generate tokens (access token is short-lived, refresh token is long-lived and httpOnly)
    const accessToken = generateAccessToken(newUser, sessionId);
    const refreshToken = generateRefreshToken(newUser, sessionId);

    // Store refresh token in DB
    await prisma.refreshToken.create({ data: { userId: newUser.id, hashedToken: await bcrypt.hash(refreshToken, 10) } });

    sendRefreshToken(res, refreshToken);
    return res.status(201).json({ accessToken, user: { id: newUser.id, fullName, email: newUser.email, state: newUser.state } });
  } catch (error) {
    console.error('Signup error:', error);
    return res.status(500).json({ message: 'Server error during registration.' });
  }
};

export const login = async (req: Request, res: Response) => {
  const { email, password, isAdminLogin } = req.body;

  if (!email || !password) {
    return res.status(400).json({ message: 'Email and password are required.' });
  }

  try {
    const user = await prisma.user.findUnique({
      where: { email },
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
    if (!user) {
      return res.status(401).json({ message: 'Invalid credentials.' });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ message: 'Invalid credentials.' });
    }

    // If isAdminLogin is true, ensure the user actually has the ADMIN role
    if (isAdminLogin && user.role !== 'ADMIN') {
      return res.status(403).json({ message: 'Unauthorized: Not an administrator.' });
    }

    const sessionId = randomBytes(16).toString('hex');

    // Generate tokens
    const accessToken = generateAccessToken(user, sessionId);
    const refreshToken = generateRefreshToken(user, sessionId);

    // Store refresh token in DB
    await prisma.refreshToken.create({ data: { userId: user.id, hashedToken: await bcrypt.hash(refreshToken, 10) } });

    sendRefreshToken(res, refreshToken);

    const fullName = [user.studentProfile?.firstName, user.studentProfile?.lastName].filter(Boolean).join(' ');
    return res.status(200).json({ accessToken, user: { id: user.id, fullName, email: user.email, state: user.state } });
  } catch (error) {
    console.error('Login error:', error);
    return res.status(500).json({ message: 'Server error during login.' });
  }
};

export const refreshToken = async (req: Request, res: Response) => {
  const token = req.cookies.jid;
  if (!token) return res.status(401).json({ accessToken: '' });

  let payload: JwtPayload;
  try {
    payload = jwt.verify(token, process.env.JWT_REFRESH_SECRET || 'supersecretjwtrefreshkey') as JwtPayload;
  } catch (err) {
    console.error('Refresh token verification error:', err);
    return res.status(401).json({ accessToken: '' });
  }

  // Token is valid, find user
  // Also, ensure the payload has a subject (user ID)
  if (!payload.sub) {
    console.error('Refresh token is missing subject (sub).');
    return res.status(401).json({ accessToken: '' });
  }

  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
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

  if (!user) return res.status(401).json({ accessToken: '' });

  const userRefreshTokens = await prisma.refreshToken.findMany({
    where: { userId: user.id, revoked: false },
  });

  const dbToken = userRefreshTokens.find(rt => bcrypt.compareSync(token, rt.hashedToken)); // Using bcrypt.compareSync

  if (!dbToken) return res.status(401).json({ accessToken: '' });

  // --- Refresh Token Rotation: Revoke the old token and issue a new one ---
  await prisma.refreshToken.update({
    where: { id: dbToken.id },
    data: { revoked: true },
  });

  // Generate a new session ID for the new tokens
  const sessionId = randomBytes(16).toString('hex');
  const newAccessToken = generateAccessToken(user, sessionId);
  const newRefreshToken = generateRefreshToken(user, sessionId);

  // Store new refresh token
  await prisma.refreshToken.create({
    data: { userId: user.id, hashedToken: await bcrypt.hash(newRefreshToken, 10) },
  });

  sendRefreshToken(res, newRefreshToken);
  // --- End Rotation ---

  return res.status(200).json({ accessToken: newAccessToken });
};

export const logout = async (req: Request, res: Response) => {
  const token = req.cookies.jid;

  if (token) {
    try {
      const payload = jwt.verify(token, process.env.JWT_REFRESH_SECRET || 'supersecretjwtrefreshkey') as JwtPayload;

      if (!payload.sub) {
        throw new Error("No sub in JWT payload");
      }

      const userRefreshTokens = await prisma.refreshToken.findMany({
        where: { userId: payload.sub, revoked: false },
      });

      const dbToken = userRefreshTokens.find(rt => bcrypt.compareSync(token, rt.hashedToken));

      if (dbToken) {
        await prisma.refreshToken.update({
          where: { id: dbToken.id },
          data: { revoked: true },
        });
      }
    } catch (error) {
      // Ignore errors, just clear the cookie
      console.error("Error during logout token revocation:", error);
    }
  }
  // Always clear the refresh token cookie from the client
  clearRefreshToken(res);
  return res.status(200).json({ message: 'Logged out successfully.' });
};
