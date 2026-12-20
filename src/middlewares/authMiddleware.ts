import { Request, Response, NextFunction } from 'express';
import jwt, { JwtPayload } from 'jsonwebtoken';
import type { AccessTokenPayload } from '../types/auth';
import { isAccessTokenRevoked, JWT_ALGORITHM, JWT_SECRET } from '../utils/tokenUtils';

export const verifyAccessToken = (req: Request, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'No token provided or invalid format.', code: 'UNAUTHENTICATED', details: {} });
  }

  const token = authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ message: 'Access token missing.', code: 'UNAUTHENTICATED', details: {} });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET, {
      algorithms: [JWT_ALGORITHM],
    }) as Partial<AccessTokenPayload> & JwtPayload & { purpose?: unknown };

    if (
      decoded.typ !== 'access'
      || decoded.purpose !== undefined
      || typeof decoded.sub !== 'string' || !decoded.sub
      || typeof decoded.sid !== 'string' || !decoded.sid
      || typeof decoded.role !== 'string' || !decoded.role
    ) {
      return res.status(401).json({ message: 'Invalid access token.', code: 'INVALID_ACCESS_TOKEN', details: {} });
    }

    const payload = decoded as AccessTokenPayload & JwtPayload;
    if (isAccessTokenRevoked(payload)) {
      return res.status(401).json({ message: 'Session has been revoked.', code: 'SESSION_REVOKED', details: {} });
    }

    req.user = payload;
    next();
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      return res.status(401).json({ message: 'Access token expired.', code: 'ACCESS_TOKEN_EXPIRED', details: {} });
    }
    return res.status(401).json({ message: 'Invalid access token.', code: 'INVALID_ACCESS_TOKEN', details: {} });
  }
};
