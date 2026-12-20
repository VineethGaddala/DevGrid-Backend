import "dotenv/config";
import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt, { JwtPayload } from 'jsonwebtoken';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { z } from 'zod';
import { UserRole } from '../generated/prisma/client';
import { prisma } from '../lib/prisma';
import { isSameOriginRequestAllowed } from '../utils/originUtils';
import {
  allowNewSessionAfterRevocation,
  generateAccessToken,
  generateRefreshToken,
  sendRefreshToken,
  clearRefreshToken,
  markSessionRevoked,
  markUserSessionsRevoked,
  JWT_ALGORITHM,
  JWT_REFRESH_SECRET,
  JWT_SECRET,
  REFRESH_TOKEN_EXPIRATION_DAYS,
} from '../utils/tokenUtils';

const REFRESH_RACE_GRACE_MS = 3_000;
const MAX_REFRESH_COOKIE_CANDIDATES = 5;
const DUMMY_BCRYPT_HASH = bcrypt.hashSync('devgrid-dummy-password-timing-guard', 10);

class RefreshRotationConflictError extends Error {}

const signupSchema = z.object({
  fullName: z.string().trim().min(1, 'All fields are required.').max(120, 'Full name is too long.'),
  email: z.string().trim().toLowerCase().email('Enter a valid email address.').max(254, 'Email is too long.'),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128, 'Password is too long.'),
  adminKey: z.string().max(256).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address.').max(254, 'Email is too long.'),
  password: z.string().min(1, 'Email and password are required.').max(128, 'Password is too long.'),
  isAdminLogin: z.boolean().optional(),
});

const timingSafeStringEqual = (a: string, b: string): boolean => {
  const hashA = createHash('sha256').update(a).digest();
  const hashB = createHash('sha256').update(b).digest();
  return timingSafeEqual(hashA, hashB);
};

const hashRefreshTokenForStorage = (token: string): string =>
  `hmac-sha256:${createHmac('sha256', JWT_REFRESH_SECRET).update(token).digest('hex')}`;

const hashRefreshTokenForLegacyBcrypt = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

const verifyRefreshTokenHash = async (token: string, hashedToken: string): Promise<boolean> => {
  if (hashedToken.startsWith('hmac-sha256:')) {
    const expected = hashRefreshTokenForStorage(token);
    const expectedBuf = Buffer.from(expected, 'utf8');
    const actualBuf = Buffer.from(hashedToken, 'utf8');
    return expectedBuf.length === actualBuf.length && timingSafeEqual(expectedBuf, actualBuf);
  }
  if (hashedToken.startsWith('$2')) {
    return bcrypt.compare(hashRefreshTokenForLegacyBcrypt(token), hashedToken);
  }
  return false;
};

const revokeIncomingCookieSessions = async (req: Request): Promise<void> => {
  const candidates = extractRefreshTokenCandidates(req);
  for (const candidate of candidates) {
    try {
      const payload = jwt.verify(candidate, JWT_REFRESH_SECRET, {
        algorithms: [JWT_ALGORITHM],
      }) as JwtPayload;
      if (typeof payload.sid === 'string' && payload.sid) {
        markSessionRevoked(payload.sid);
        await prisma.refreshToken.updateMany({
          where: { id: payload.sid, revoked: false },
          data: { revoked: true, revokedReason: 'LOGGED_OUT' },
        });
      }
    } catch {
      // Ignore expired/invalid prior cookies during fresh login or signup.
    }
  }
};

/**
 * Prunes expired and stale revoked refresh tokens from the database
 * to prevent indefinite table growth and database bloat.
 */
export const pruneStaleTokens = async (userId?: string) => {
  try {
    const now = new Date();
    const expirationCutoff = new Date(now.getTime() - REFRESH_TOKEN_EXPIRATION_DAYS * 24 * 60 * 60 * 1000);
    await prisma.refreshToken.deleteMany({
      where: {
        ...(userId ? { userId } : {}),
        OR: [
          { expiresAt: { lt: now } },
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
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || 'Invalid registration details.';
    return res.status(400).json({ message: firstIssue, code: 'INVALID_INPUT', details: {} });
  }

  const { fullName, email, password, adminKey } = parsed.data;
  const ADMIN_REGISTRATION_KEY = process.env.ADMIN_REGISTRATION_KEY;

  try {
    const existingUser = await prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true },
    });
    if (existingUser) {
      return res.status(409).json({ message: 'User with this email already exists.' });
    }

    let role: UserRole = 'STUDENT';
    if (adminKey) {
      if (ADMIN_REGISTRATION_KEY && timingSafeStringEqual(adminKey, ADMIN_REGISTRATION_KEY)) {
        role = 'ADMIN';
      } else {
        return res.status(403).json({ message: 'Invalid Admin Key.' });
      }
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);
    const nameParts = fullName.split(/\s+/).filter(Boolean);

    const newUser = await prisma.user.create({
      data: {
        email,
        passwordHash,
        role,
        studentProfile: {
          create: {
            firstName: nameParts[0] || fullName,
            lastName: nameParts.slice(1).join(' ') || null,
          },
        },
      },
      include: {
        studentProfile: true,
      },
    });

    await revokeIncomingCookieSessions(req);

    // Anchor sessionId to the primary key id of the RefreshToken record
    const sessionId = randomUUID();
    const accessToken = generateAccessToken(newUser, sessionId);
    const refreshToken = generateRefreshToken(newUser, sessionId);
    const hashedToken = hashRefreshTokenForStorage(refreshToken);

    await prisma.refreshToken.create({
      data: {
        id: sessionId,
        userId: newUser.id,
        hashedToken,
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_EXPIRATION_DAYS * 24 * 60 * 60 * 1000),
      },
    });
    allowNewSessionAfterRevocation(newUser.id, sessionId);

    sendRefreshToken(res, refreshToken);
    return res.status(201).json({
      accessToken,
      user: { id: newUser.id, fullName, email: newUser.email, state: newUser.state },
    });
  } catch (error: unknown) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      return res.status(409).json({ message: 'User with this email already exists.' });
    }
    console.error('Signup error:', error);
    return res.status(500).json({ message: 'Server error during registration.' });
  }
};

export const login = async (req: Request, res: Response) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Email and password are required.', code: 'INVALID_INPUT', details: {} });
  }

  const { email, password, isAdminLogin } = parsed.data;

  try {
    const user = (await prisma.user.findUnique({
      where: { email },
      include: {
        studentProfile: true,
      },
    })) ?? (await prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      include: {
        studentProfile: true,
      },
    }));

    // Always run bcrypt.compare to normalize timing and avoid pre-auth account enumeration.
    const isMatch = await bcrypt.compare(password, user ? user.passwordHash : DUMMY_BCRYPT_HASH);
    if (!user || !isMatch) {
      return res.status(401).json({ message: 'Invalid credentials.' });
    }

    if (!user.isActive) {
      return res.status(403).json({
        message: 'Account is deactivated. Please contact support.',
        code: 'ACCOUNT_DEACTIVATED',
        details: {},
      });
    }

    if (isAdminLogin && user.role !== 'ADMIN') {
      return res.status(403).json({ message: 'Unauthorized: Not an administrator.' });
    }

    await revokeIncomingCookieSessions(req);

    const sessionId = randomUUID();
    const accessToken = generateAccessToken(user, sessionId);
    const refreshToken = generateRefreshToken(user, sessionId);
    const hashedToken = hashRefreshTokenForStorage(refreshToken);

    await prisma.refreshToken.create({
      data: {
        id: sessionId,
        userId: user.id,
        hashedToken,
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_EXPIRATION_DAYS * 24 * 60 * 60 * 1000),
      },
    });
    allowNewSessionAfterRevocation(user.id, sessionId);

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
  const rawHeader = req.headers?.cookie;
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
      if (candidates.length >= MAX_REFRESH_COOKIE_CANDIDATES) break;
    }
  }
  const cookieParserVal = req.cookies?.jid;
  if (typeof cookieParserVal === 'string' && cookieParserVal && !candidates.includes(cookieParserVal)) {
    candidates.unshift(cookieParserVal);
  }
  return candidates.slice(0, MAX_REFRESH_COOKIE_CANDIDATES);
};

export const refreshToken = async (req: Request, res: Response) => {
  if (!isSameOriginRequestAllowed(req)) {
    return res.status(403).json({
      message: 'Cross-site session refresh rejected.',
      code: 'CSRF_ORIGIN_REJECTED',
      details: {},
    });
  }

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
    let candidatePayload: JwtPayload & { typ?: unknown; purpose?: unknown };
    try {
      candidatePayload = jwt.verify(candidate, JWT_REFRESH_SECRET, {
        algorithms: [JWT_ALGORITHM],
      }) as JwtPayload & { typ?: unknown; purpose?: unknown };
    } catch (err) {
      console.error('Refresh token verification error:', err);
      lastErrorStatus = {
        status: 401,
        body: { message: 'Invalid or expired refresh token.', code: 'INVALID_REFRESH_TOKEN', details: {} },
      };
      continue;
    }

    if (
      candidatePayload.purpose !== undefined
      || (candidatePayload.typ !== undefined && candidatePayload.typ !== 'refresh')
      || typeof candidatePayload.sub !== 'string' || !candidatePayload.sub
      || typeof candidatePayload.sid !== 'string' || !candidatePayload.sid
    ) {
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

    if (
      candidateUser.tokenValidAfter
      && typeof candidatePayload.iat === 'number'
      && candidatePayload.iat * 1000 < candidateUser.tokenValidAfter.getTime()
    ) {
      lastErrorStatus = {
        status: 401,
        body: { message: 'Session has been revoked.', code: 'SESSION_REVOKED', details: {} },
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

    if (candidateDbToken.expiresAt && candidateDbToken.expiresAt <= new Date()) {
      lastErrorStatus = {
        status: 401,
        body: { message: 'Refresh token expired.', code: 'INVALID_REFRESH_TOKEN', details: {} },
      };
      continue;
    }

    if (candidateDbToken.revoked) {
      if (candidateDbToken.revokedReason === 'LOGGED_OUT' || candidateDbToken.revokedReason === 'COMPROMISED') {
        lastErrorStatus = {
          status: 401,
          body: { message: 'Session has been revoked.', code: 'SESSION_REVOKED', details: {} },
        };
        continue;
      }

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
      const revokedAt = new Date();
      console.warn(`Suspicious refresh token reuse detected for user ${lastErrorStatus.compromisedUserId}. Revoking all sessions.`);
      markUserSessionsRevoked(lastErrorStatus.compromisedUserId);
      await prisma.refreshToken.updateMany({
        where: { userId: lastErrorStatus.compromisedUserId, revoked: false },
        data: { revoked: true, revokedReason: 'COMPROMISED' },
      });
      await prisma.user.update({
        where: { id: lastErrorStatus.compromisedUserId },
        data: { tokenValidAfter: revokedAt },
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
  // Conditionally revoke old token (revoked: false) and create new token inside a single transaction.
  const nextSessionId = randomUUID();
  const newAccessToken = generateAccessToken(user, nextSessionId);
  const newRefreshToken = generateRefreshToken(user, nextSessionId);
  const newHashedToken = hashRefreshTokenForStorage(newRefreshToken);
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_EXPIRATION_DAYS * 24 * 60 * 60 * 1000);

  try {
    await prisma.$transaction(async (tx) => {
      const updated = await tx.refreshToken.updateMany({
        where: { id: dbToken.id, revoked: false },
        data: { revoked: true, revokedReason: 'ROTATED', replacedById: nextSessionId },
      });
      if (updated.count !== 1) {
        throw new RefreshRotationConflictError();
      }
      await tx.refreshToken.create({
        data: {
          id: nextSessionId,
          userId: user.id,
          hashedToken: newHashedToken,
          expiresAt,
        },
      });
    });
  } catch (rotationError) {
    if (rotationError instanceof RefreshRotationConflictError) {
      return res.status(409).json({
        message: 'Session was just refreshed by another request.',
        code: 'REFRESH_RACE_RETRY',
        details: {},
      });
    }
    console.error('Failed to atomically rotate refresh token:', rotationError);
    return res.status(500).json({
      message: 'Server error during session refresh.',
      code: 'ROTATION_FAILED',
      details: {},
    });
  }

  allowNewSessionAfterRevocation(user.id, nextSessionId);
  sendRefreshToken(res, newRefreshToken);
  return res.status(200).json({ accessToken: newAccessToken });
};

export const logout = async (req: Request, res: Response) => {
  if (!isSameOriginRequestAllowed(req)) {
    return res.status(403).json({
      message: 'Cross-site logout request rejected.',
      code: 'CSRF_ORIGIN_REJECTED',
      details: {},
    });
  }

  const sidsToRevoke = new Set<string>();
  const candidates = extractRefreshTokenCandidates(req);

  for (const token of candidates) {
    try {
      const payload = jwt.verify(token, JWT_REFRESH_SECRET, {
        algorithms: [JWT_ALGORITHM],
      }) as JwtPayload;
      if (typeof payload?.sid === 'string' && payload.sid) {
        sidsToRevoke.add(payload.sid);
      }
    } catch (error) {
      console.error('Error during logout token verification:', error);
    }
  }

  const authHeader = req.headers?.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearerToken = authHeader.slice(7).trim();
    if (bearerToken) {
      try {
        const accessPayload = jwt.verify(bearerToken, JWT_SECRET, {
          algorithms: [JWT_ALGORITHM],
        }) as JwtPayload & { typ?: unknown };
        if (accessPayload?.typ === 'access' && typeof accessPayload.sid === 'string' && accessPayload.sid) {
          sidsToRevoke.add(accessPayload.sid);
        }
      } catch {
        // Ignore expired/invalid bearer token during logout.
      }
    }
  }

  for (const sid of sidsToRevoke) {
    markSessionRevoked(sid);
    try {
      await prisma.refreshToken.updateMany({
        where: { id: sid, revoked: false },
        data: { revoked: true, revokedReason: 'LOGGED_OUT' },
      });
    } catch (error) {
      console.error('Error during logout token revocation:', error);
    }
  }

  clearRefreshToken(res);
  return res.status(200).json({ message: 'Logged out successfully.' });
};
