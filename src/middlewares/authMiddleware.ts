import { Request, Response, NextFunction } from 'express';
import jwt, { JwtPayload } from 'jsonwebtoken';
import type { AccessTokenPayload } from '../types/auth';



const JWT_SECRET = process.env.JWT_SECRET || 'supersecretjwtkey';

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
    // Attach the decoded user payload to the request object
    req.user = decoded;
    next(); // Proceed to the next middleware/route handler
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      // If the token is expired, we can still decode it to get the payload
      // This is useful for refresh token logic that might need user info
      const expiredPayload = jwt.decode(token) as AccessTokenPayload & JwtPayload;
      req.user = expiredPayload; // Attach expired user info
      return res.status(401).json({ message: 'Access token expired.', code: 'ACCESS_TOKEN_EXPIRED', details: {} });
    }
    // For other errors (malformed, invalid signature), treat as invalid token
    return res.status(401).json({ message: 'Invalid access token.', code: 'INVALID_ACCESS_TOKEN', details: {} });
  }
};
