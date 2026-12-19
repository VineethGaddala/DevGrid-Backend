import jwt from 'jsonwebtoken';
import { Response } from 'express';
import type { AccessTokenPayload, RefreshTokenPayload, TokenUser } from '../types/auth';

export type { AccessTokenPayload } from '../types/auth';

const JWT_SECRET = process.env.JWT_SECRET || 'supersecretjwtkey';
const JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'supersecretjwtrefreshkey';

export { JWT_SECRET, JWT_REFRESH_SECRET };

const ACCESS_TOKEN_EXPIRATION = '15m'; // Short-lived access token
export const REFRESH_TOKEN_EXPIRATION_DAYS = 7;
export const COOKIE_PATH = process.env.REFRESH_TOKEN_COOKIE_PATH || '/';
const LEGACY_COOKIE_PATHS = ['/auth', '/api/auth'];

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
  const domain = process.env.REFRESH_TOKEN_COOKIE_DOMAIN?.trim() || undefined;
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: configuredSameSite || (isProduction ? ('none' as const) : ('lax' as const)),
    path,
    ...(domain ? { domain } : {}),
  };
};

const clearLegacyCookiePaths = (res: Response) => {
  for (const legacyPath of LEGACY_COOKIE_PATHS) {
    if (legacyPath !== COOKIE_PATH) {
      res.cookie('jid', '', {
        ...getCookieOptions(legacyPath),
        expires: new Date(0),
      });
    }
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
