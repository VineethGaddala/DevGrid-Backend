import "dotenv/config";
import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt, { JwtPayload } from 'jsonwebtoken';
import { UserRole } from '../generated/prisma/client';
import { createHash, randomUUID } from 'crypto';
import { prisma } from '../lib/prisma';
import {
  allowNewSessionAfterRevocation,
  generateAccessToken,
  generateRefreshToken,
  sendRefreshToken,
  clearRefreshToken,
  markSessionRevoked,
  markUserSessionsRevoked,
  JWT_REFRESH_SECRET,
  REFRESH_TOKEN_EXPIRATION_DAYS,
} from '../utils/tokenUtils';

const REFRESH_RACE_GRACE_MS = 15_000;

const hashRefreshTokenForBcrypt = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

const verifyRefreshTokenHash = async (token: string, hashedToken: string): Promise<boolean> => {
  if (await bcrypt.compare(hashRefreshTokenForBcrypt(token), hashedToken)) {
    return true;
  }
  // Backwards compatibility for tokens hashed prior to SHA-256 pre-hashing
  return bcrypt.compare(token, hashedToken);
};

/**
 * Prunes expired and stale revoked refresh tokens from the database
 * to prevent indefinite table growth and database bloat.
 */
export const pruneStaleTokens = async (userId?: string) => {
  try {
    const expirationCutoff = new Date(Date.now() - REFRESH_TOKEN_EXPIRATION_DAYS * 24 * 60 * 60 * 1000);
    await prisma.refreshToken.deleteMany({
      where: {
        ...(userId ? { userId } : {}),
        OR: [
          { createdAt: { lt: expirationCutoff } },
          { revoked: true, updatedAt: { lt: expirationCutoff } },
        ],
      },
    });
  } catch (error) {
    console.error('Failed to prune stale refresh tokens:', error);
  }
};

export const signup = async (req: Request, res: Response) => {
  const { fullName, email, password, adminKey } = req.body;
  const ADMIN_REGISTRATION_KEY = process.env.ADMIN_REGISTRATION_KEY;

  if (!fullName || !email || !password) {
    return res.status(400).json({ message: 'All fields are required.' });
  }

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
      include: {
        studentProfile: true,
      },
    });

    // Anchor sessionId to the primary key id of the RefreshToken record
    const sessionId = randomUUID();

    // Generate tokens
    const accessToken = generateAccessToken(newUser, sessionId);
    const refreshToken = generateRefreshToken(newUser, sessionId);
    const hashedToken = await bcrypt.hash(hashRefreshTokenForBcrypt(refreshToken), 10);

    // Store refresh token in DB with the exact sessionId as its primary key
    await prisma.refreshToken.create({
      data: {
        id: sessionId,
        userId: newUser.id,
        hashedToken,
      },
    });
    allowNewSessionAfterRevocation(newUser.id, sessionId);

    sendRefreshToken(res, refreshToken);
    return res.status(201).json({
      accessToken,
      user: { id: newUser.id, fullName, email: newUser.email, state: newUser.state },
    });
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
      include: {
        studentProfile: true,
      },
    });
    if (!user) {
      return res.status(401).json({ message: 'Invalid credentials.' });
    }

    if (!user.isActive) {
      return res.status(403).json({
        message: 'Account is deactivated. Please contact support.',
        code: 'ACCOUNT_DEACTIVATED',
        details: {},
      });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ message: 'Invalid credentials.' });
    }

    // If isAdminLogin is true, ensure the user actually has the ADMIN role
    if (isAdminLogin && user.role !== 'ADMIN') {
      return res.status(403).json({ message: 'Unauthorized: Not an administrator.' });
    }

    // Anchor sessionId to the primary key id of the RefreshToken record
    const sessionId = randomUUID();

    // Generate tokens
    const accessToken = generateAccessToken(user, sessionId);
    const refreshToken = generateRefreshToken(user, sessionId);
    const hashedToken = await bcrypt.hash(hashRefreshTokenForBcrypt(refreshToken), 10);

    // Store refresh token in DB with the exact sessionId as its primary key
    await prisma.refreshToken.create({
      data: {
        id: sessionId,
        userId: user.id,
        hashedToken,
      },
    });
    allowNewSessionAfterRevocation(user.id, sessionId);

    // Clean up stale tokens for this user in background
    void pruneStaleTokens(user.id);

    sendRefreshToken(res, refreshToken);

    const fullName = [user.studentProfile?.firstName, user.studentProfile?.lastName].filter(Boolean).join(' ');
    return res.status(200).json({
      accessToken,
      user: { id: user.id, fullName, email: user.email, state: user.state },
    });
  } catch (error) {
    console.error('Login error:', error);
    return res.status(500).json({ message: 'Server error during login.' });
  }
};

const extractRefreshTokenCandidates = (req: Request): string[] => {
  const candidates: string[] = [];
  const rawHeader = req.headers.cookie;
  if (typeof rawHeader === 'string') {
    for (const part of rawHeader.split(';')) {
      const eqIndex = part.indexOf('=');
      if (eqIndex === -1) continue;
      const name = part.slice(0, eqIndex).trim();
      if (name !== 'jid') continue;
      const rawVal = part.slice(eqIndex + 1).trim();
      try {
        const decoded = decodeURIComponent(rawVal);
        if (decoded && !candidates.includes(decoded)) {
          candidates.push(decoded);
        }
      } catch {
        if (rawVal && !candidates.includes(rawVal)) {
          candidates.push(rawVal);
        }
      }
    }
  }
  const cookieParserVal = req.cookies?.jid;
  if (typeof cookieParserVal === 'string' && cookieParserVal && !candidates.includes(cookieParserVal)) {
    candidates.unshift(cookieParserVal);
  }
  return candidates;
};

export const refreshToken = async (req: Request, res: Response) => {
  const candidates = extractRefreshTokenCandidates(req);
  if (candidates.length === 0) {
    clearRefreshToken(res);
    return res.status(401).json({
      message: 'Refresh token missing.',
      code: 'UNAUTHENTICATED',
      details: {},
    });
  }

  let token: string | null = null;
  let payload: JwtPayload | null = null;
  let dbToken: Awaited<ReturnType<typeof prisma.refreshToken.findUnique>> = null;
  let user: Awaited<ReturnType<typeof prisma.user.findUnique<{ where: { id: string }; include: { studentProfile: true } }>>> = null;
  let lastErrorStatus: { status: number; body: Record<string, unknown>; compromisedUserId?: string } | null = null;

  for (const candidate of candidates) {
    let candidatePayload: JwtPayload;
    try {
      candidatePayload = jwt.verify(candidate, JWT_REFRESH_SECRET) as JwtPayload;
    } catch (err) {
      console.error('Refresh token verification error:', err);
      lastErrorStatus = {
        status: 401,
        body: { message: 'Invalid or expired refresh token.', code: 'INVALID_REFRESH_TOKEN', details: {} },
      };
      continue;
    }

    if (!candidatePayload.sub || !candidatePayload.sid) {
      lastErrorStatus = {
        status: 401,
        body: { message: 'Malformed refresh token payload.', code: 'UNAUTHENTICATED', details: {} },
      };
      continue;
    }

    const candidateUser = await prisma.user.findUnique({
      where: { id: candidatePayload.sub },
      include: { studentProfile: true },
    });

    if (!candidateUser || !candidateUser.isActive) {
      lastErrorStatus = {
        status: 401,
        body: { message: 'User not found or account is deactivated.', code: 'UNAUTHENTICATED', details: {} },
      };
      continue;
    }

    const candidateDbToken = await prisma.refreshToken.findUnique({
      where: { id: candidatePayload.sid },
    });

    if (!candidateDbToken || candidateDbToken.userId !== candidateUser.id) {
      lastErrorStatus = {
        status: 401,
        body: { message: 'Session not found or expired.', code: 'UNAUTHENTICATED', details: {} },
      };
      continue;
    }

    if (candidateDbToken.revoked) {
      const msSinceRevoked = Date.now() - candidateDbToken.updatedAt.getTime();
      if (msSinceRevoked < REFRESH_RACE_GRACE_MS) {
        lastErrorStatus = {
          status: 409,
          body: { message: 'Session was just refreshed by another request.', code: 'REFRESH_RACE_RETRY', details: {} },
        };
      } else {
        lastErrorStatus = {
          status: 401,
          body: {
            message: 'Compromised token reuse detected. All sessions have been terminated.',
            code: 'TOKEN_COMPROMISED',
            details: {},
          },
          compromisedUserId: candidateUser.id,
        };
      }
      continue;
    }

    const isMatch = await verifyRefreshTokenHash(candidate, candidateDbToken.hashedToken);
    if (!isMatch) {
      lastErrorStatus = {
        status: 401,
        body: { message: 'Invalid session token.', code: 'UNAUTHENTICATED', details: {} },
      };
      continue;
    }

    token = candidate;
    payload = candidatePayload;
    dbToken = candidateDbToken;
    user = candidateUser;
    break;
  }

  if (!token || !payload || !dbToken || !user) {
    if (lastErrorStatus?.status === 409) {
      return res.status(409).json(lastErrorStatus.body);
    }
    if (lastErrorStatus?.compromisedUserId) {
      console.warn(`Suspicious refresh token reuse detected for user ${lastErrorStatus.compromisedUserId}. Revoking all sessions.`);
      markUserSessionsRevoked(lastErrorStatus.compromisedUserId);
      await prisma.refreshToken.updateMany({
        where: { userId: lastErrorStatus.compromisedUserId },
        data: { revoked: true },
      });
    }
    clearRefreshToken(res);
    return res.status(lastErrorStatus?.status ?? 401).json(
      lastErrorStatus?.body ?? {
        message: 'Invalid or expired refresh token.',
        code: 'INVALID_REFRESH_TOKEN',
        details: {},
      },
    );
  }

  // 4. Atomic Token Rotation:
  // Revoke old token and create new token inside a single database transaction.
  const nextSessionId = randomUUID();
  const newAccessToken = generateAccessToken(user, nextSessionId);
  const newRefreshToken = generateRefreshToken(user, nextSessionId);
  const newHashedToken = await bcrypt.hash(hashRefreshTokenForBcrypt(newRefreshToken), 10);

  try {
    await prisma.$transaction([
      prisma.refreshToken.update({
        where: { id: dbToken.id },
        data: { revoked: true },
      }),
      prisma.refreshToken.create({
        data: {
          id: nextSessionId,
          userId: user.id,
          hashedToken: newHashedToken,
        },
      }),
    ]);
  } catch (rotationError) {
    console.error('Failed to atomically rotate refresh token:', rotationError);
    return res.status(500).json({
      message: 'Server error during session refresh.',
      code: 'ROTATION_FAILED',
      details: {},
    });
  }

  // Clean up stale tokens asynchronously
  void pruneStaleTokens(user.id);

  sendRefreshToken(res, newRefreshToken);
  return res.status(200).json({ accessToken: newAccessToken });
};

export const logout = async (req: Request, res: Response) => {
  const candidates = extractRefreshTokenCandidates(req);

  for (const token of candidates) {
    try {
      const payload = jwt.verify(token, JWT_REFRESH_SECRET) as JwtPayload;

      if (payload?.sid) {
        markSessionRevoked(payload.sid);
        await prisma.refreshToken.updateMany({
          where: { id: payload.sid, revoked: false },
          data: { revoked: true },
        });
      }
    } catch (error) {
      console.error("Error during logout token revocation:", error);
    }
  }

  // Always clear the refresh token cookie from the client
  clearRefreshToken(res);
  return res.status(200).json({ message: 'Logged out successfully.' });
};
