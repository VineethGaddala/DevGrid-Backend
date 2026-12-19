import { Request, Response, NextFunction } from 'express';
import jwt, { JwtPayload } from 'jsonwebtoken';
import type { AccessTokenPayload } from '../types/auth';
import { isAccessTokenRevoked, JWT_SECRET } from '../utils/tokenUtils';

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
    // Verify the access token using the JWT_SECRET
    const decoded = jwt.verify(token, JWT_SECRET) as AccessTokenPayload & JwtPayload;
    if (isAccessTokenRevoked(decoded)) {
      return res.status(401).json({ message: 'Session has been revoked.', code: 'SESSION_REVOKED', details: {} });
    }
    // Attach the decoded user payload to the request object
    req.user = decoded;
    next(); // Proceed to the next middleware/route handler
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      return res.status(401).json({ message: 'Access token expired.', code: 'ACCESS_TOKEN_EXPIRED', details: {} });
    }
    // For other errors (malformed, invalid signature), treat as invalid token
    return res.status(401).json({ message: 'Invalid access token.', code: 'INVALID_ACCESS_TOKEN', details: {} });
  }
};
