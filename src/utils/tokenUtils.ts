import { createHmac } from 'crypto';
import jwt from 'jsonwebtoken';
import { Response } from 'express';
import { prisma } from '../lib/prisma';
import type { AccessTokenPayload, RefreshTokenPayload, TokenUser } from '../types/auth';

export type { AccessTokenPayload } from '../types/auth';

export const JWT_ALGORITHM = 'HS256' as const;

const isTestRuntime = (): boolean =>
  process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';

const resolveJwtSecret = (envKey: 'JWT_SECRET' | 'JWT_REFRESH_SECRET', testFallback: string): string => {
  const value = process.env[envKey]?.trim();
  if (value) {
    if (process.env.NODE_ENV === 'production' && value.length < 32) {
      throw new Error(`${envKey} must be at least 32 characters in production.`);
    }
    return value;
  }
  if (isTestRuntime()) {
    return testFallback;
  }
  throw new Error(`${envKey} environment variable is required.`);
};

const JWT_SECRET = resolveJwtSecret('JWT_SECRET', 'test-only-access-secret-min-32-chars-devgrid');
const JWT_REFRESH_SECRET = resolveJwtSecret('JWT_REFRESH_SECRET', 'test-only-refresh-secret-min-32-chars-devgrid');

if (process.env.NODE_ENV === 'production' && JWT_SECRET === JWT_REFRESH_SECRET) {
  throw new Error('JWT_SECRET and JWT_REFRESH_SECRET must be distinct in production.');
}

// Separate domain-isolated secret for GitHub OAuth state JWTs so they can never verify as access tokens.
const OAUTH_STATE_SECRET =
  process.env.GITHUB_OAUTH_STATE_SECRET?.trim()
  || createHmac('sha256', JWT_SECRET).update('devgrid:github-oauth-state-v1').digest('hex');

export { JWT_SECRET, JWT_REFRESH_SECRET, OAUTH_STATE_SECRET };

const ACCESS_TOKEN_EXPIRATION = '15m'; // Short-lived access token
export const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000;
export const REFRESH_TOKEN_EXPIRATION_DAYS = 7;
const COOKIE_PATH = '/';
const LEGACY_COOKIE_PATHS = ['/auth', '/api/auth'];
const VALID_SAMESITE_VALUES = new Set(['lax', 'strict', 'none']);

// Short-lived in-memory revocation cache (bounded by access token TTL) hydrated from
// Postgres on startup so logged-out or compromised sessions stay rejected after restarts.
const revokedSessionExpirations = new Map<string, number>();
const revokedUserSessions = new Map<string, { expiresAtMs: number; exemptSids: Set<string> }>();

const pruneRevocationCaches = (now = Date.now()) => {
  for (const [sid, expiresAtMs] of revokedSessionExpirations) {
    if (expiresAtMs <= now) {
      revokedSessionExpirations.delete(sid);
    }
  }
  for (const [userId, entry] of revokedUserSessions) {
    if (entry.expiresAtMs <= now) {
      revokedUserSessions.delete(userId);
    }
  }
};

export const markSessionRevoked = (sessionId: string, expiresAtMs = Date.now() + ACCESS_TOKEN_TTL_MS) => {
  const now = Date.now();
  pruneRevocationCaches(now);
  if (expiresAtMs > now) {
    revokedSessionExpirations.set(sessionId, expiresAtMs);
  }
};

export const markUserSessionsRevoked = (userId: string, expiresAtMs = Date.now() + ACCESS_TOKEN_TTL_MS) => {
  const now = Date.now();
  pruneRevocationCaches(now);
  if (expiresAtMs <= now) return;

  const existing = revokedUserSessions.get(userId);
  if (existing && existing.expiresAtMs > now) {
    existing.expiresAtMs = Math.max(existing.expiresAtMs, expiresAtMs);
    existing.exemptSids.clear();
    return;
  }

  revokedUserSessions.set(userId, {
    expiresAtMs,
    exemptSids: new Set(),
  });
};

export const allowNewSessionAfterRevocation = (userId: string, sessionId: string) => {
  const entry = revokedUserSessions.get(userId);
  if (entry && entry.expiresAtMs > Date.now()) {
    entry.exemptSids.add(sessionId);
  }
};

export const isAccessTokenRevoked = (payload: Pick<AccessTokenPayload, 'sub' | 'sid'>): boolean => {
  const now = Date.now();
  const sidExpiry = revokedSessionExpirations.get(payload.sid);
  if (sidExpiry !== undefined) {
    if (sidExpiry > now) return true;
    revokedSessionExpirations.delete(payload.sid);
  }

  const userEntry = revokedUserSessions.get(payload.sub);
  if (userEntry) {
    if (userEntry.expiresAtMs > now) {
      return !userEntry.exemptSids.has(payload.sid);
    }
    revokedUserSessions.delete(payload.sub);
  }

  return false;
};

/**
 * Hydrates / synchronizes the bounded access-token revocation caches from Postgres
 * so logged-out and compromised sessions stay revoked across server restarts and replicas.
 */
export const syncRevocationCachesFromDb = async (): Promise<void> => {
  const now = Date.now();
  const cutoff = new Date(now - ACCESS_TOKEN_TTL_MS);
  pruneRevocationCaches(now);

  try {
    const [recentlyRevokedTokens, recentlyInvalidatedUsers] = await Promise.all([
      prisma.refreshToken.findMany({
        where: {
          revoked: true,
          revokedReason: { in: ['LOGGED_OUT', 'COMPROMISED'] },
          updatedAt: { gt: cutoff },
        },
        select: { id: true, updatedAt: true },
      }),
      prisma.user.findMany({
        where: {
          tokenValidAfter: { gt: cutoff },
        },
        select: {
          id: true,
          tokenValidAfter: true,
          refreshTokens: {
            where: {
              revoked: false,
              createdAt: { gt: cutoff },
            },
            select: { id: true, createdAt: true },
          },
        },
      }),
    ]);

    for (const row of recentlyRevokedTokens) {
      markSessionRevoked(row.id, row.updatedAt.getTime() + ACCESS_TOKEN_TTL_MS);
    }

    for (const user of recentlyInvalidatedUsers) {
      if (!user.tokenValidAfter) continue;
      const validAfterMs = user.tokenValidAfter.getTime();
      const expiresAtMs = validAfterMs + ACCESS_TOKEN_TTL_MS;
      if (expiresAtMs <= now) continue;

      const existing = revokedUserSessions.get(user.id);
      if (!existing || existing.expiresAtMs < validAfterMs + ACCESS_TOKEN_TTL_MS) {
        revokedUserSessions.set(user.id, {
          expiresAtMs,
          exemptSids: new Set(),
        });
      }
      const entry = revokedUserSessions.get(user.id)!;
      for (const activeSession of user.refreshTokens) {
        if (activeSession.createdAt.getTime() >= validAfterMs) {
          entry.exemptSids.add(activeSession.id);
        }
      }
    }
  } catch (error) {
    console.error('Failed to sync revocation caches from database:', error);
  }
};

export const generateAccessToken = (user: TokenUser, sessionId: string): string => {
  const payload: AccessTokenPayload = {
    typ: 'access',
    sub: user.id,
    role: user.role,
    sid: sessionId,
    state: user.state,
    techRole: user.studentProfile?.careerPath ?? null,
  };
  return jwt.sign(payload, JWT_SECRET, { expiresIn: ACCESS_TOKEN_EXPIRATION, algorithm: JWT_ALGORITHM });
};

export const generateRefreshToken = (user: Pick<TokenUser, 'id'>, sessionId: string): string => {
  const payload: RefreshTokenPayload = { typ: 'refresh', sub: user.id, sid: sessionId };
  return jwt.sign(payload, JWT_REFRESH_SECRET, {
    expiresIn: `${REFRESH_TOKEN_EXPIRATION_DAYS}d`,
    algorithm: JWT_ALGORITHM,
  });
};

const resolveSameSitePolicy = (isProduction: boolean): 'lax' | 'strict' | 'none' => {
  const raw = process.env.REFRESH_TOKEN_SAMESITE?.trim().toLowerCase();
  if (raw) {
    if (!VALID_SAMESITE_VALUES.has(raw)) {
      throw new Error(`Invalid REFRESH_TOKEN_SAMESITE "${raw}". Expected lax, strict, or none.`);
    }
    return raw as 'lax' | 'strict' | 'none';
  }
  return isProduction ? 'none' : 'lax';
};

const getCookieOptions = (path = COOKIE_PATH) => {
  const isProduction = process.env.NODE_ENV === 'production';
  const sameSite = resolveSameSitePolicy(isProduction);
  const secure = isProduction || sameSite === 'none';
  return {
    httpOnly: true,
    secure,
    sameSite,
    path,
  };
};

const clearLegacyCookiePaths = (res: Response) => {
  for (const legacyPath of LEGACY_COOKIE_PATHS) {
    res.cookie('jid', '', {
      ...getCookieOptions(legacyPath),
      expires: new Date(0),
    });
  }
};

export const sendRefreshToken = (res: Response, token: string) => {
  clearLegacyCookiePaths(res);
  res.cookie('jid', token, {
    ...getCookieOptions(),
    maxAge: REFRESH_TOKEN_EXPIRATION_DAYS * 24 * 60 * 60 * 1000,
  });
};

export const clearRefreshToken = (res: Response) => {
  clearLegacyCookiePaths(res);
  res.cookie('jid', '', {
    ...getCookieOptions(),
    expires: new Date(0),
  });
};
