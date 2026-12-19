import jwt from 'jsonwebtoken';
import { Response } from 'express';
import type { AccessTokenPayload, RefreshTokenPayload, TokenUser } from '../types/auth';

export type { AccessTokenPayload } from '../types/auth';

const JWT_SECRET = process.env.JWT_SECRET || 'supersecretjwtkey';
const JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'supersecretjwtrefreshkey';

export { JWT_SECRET, JWT_REFRESH_SECRET };

const ACCESS_TOKEN_EXPIRATION = '15m'; // Short-lived access token
const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000;
export const REFRESH_TOKEN_EXPIRATION_DAYS = 7;
const COOKIE_PATH = '/';
const LEGACY_COOKIE_PATHS = ['/auth', '/api/auth'];

// Short-lived in-memory revocation cache (bounded by access token TTL) so
// logged-out or compromised sessions are rejected immediately without DB queries.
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

export const markSessionRevoked = (sessionId: string) => {
  const now = Date.now();
  pruneRevocationCaches(now);
  revokedSessionExpirations.set(sessionId, now + ACCESS_TOKEN_TTL_MS);
};

export const markUserSessionsRevoked = (userId: string) => {
  const now = Date.now();
  pruneRevocationCaches(now);
  revokedUserSessions.set(userId, {
    expiresAtMs: now + ACCESS_TOKEN_TTL_MS,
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

export const generateAccessToken = (user: TokenUser, sessionId: string): string => {
  const payload: AccessTokenPayload = {
    sub: user.id,
    role: user.role,
    sid: sessionId,
    state: user.state,
    techRole: user.studentProfile?.careerPath ?? null,
  };
  return jwt.sign(payload, JWT_SECRET, { expiresIn: ACCESS_TOKEN_EXPIRATION });
};

export const generateRefreshToken = (user: Pick<TokenUser, 'id'>, sessionId: string): string => {
  const payload: RefreshTokenPayload = { sub: user.id, sid: sessionId };
  return jwt.sign(payload, JWT_REFRESH_SECRET, {
    expiresIn: `${REFRESH_TOKEN_EXPIRATION_DAYS}d`,
  });
};

const getCookieOptions = (path = COOKIE_PATH) => {
  const isProduction = process.env.NODE_ENV === 'production';
  const configuredSameSite = process.env.REFRESH_TOKEN_SAMESITE as 'lax' | 'strict' | 'none' | undefined;
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: configuredSameSite || (isProduction ? ('none' as const) : ('lax' as const)),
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
