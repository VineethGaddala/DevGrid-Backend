import { Request, Response, NextFunction } from 'express';
import jwt, { JwtPayload } from 'jsonwebtoken';

// Extend the Request type to include a 'user' property
declare global {
  namespace Express {
    interface Request {
      user?: JwtPayload & { sub: string; role: string; sid: string }; // Add properties from your AccessTokenPayload
    }
  }
}

const JWT_SECRET = process.env.JWT_SECRET || 'supersecretjwtkey';

export const verifyAccessToken = (req: Request, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'No token provided or invalid format.' });
  }

  const token = authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ message: 'Access token missing.' });
  }

  try {
    // Verify the access token using the JWT_SECRET
    const decoded = jwt.verify(token, JWT_SECRET) as JwtPayload & { sub: string; role: string; sid: string };
    
    // Attach the decoded user payload to the request object
    req.user = decoded;
    next(); // Proceed to the next middleware/route handler
  } catch (error) {
    console.error('Access token verification failed:', error);
    // If token is expired, malformed, or signature is invalid
    return res.status(401).json({ message: 'Invalid or expired access token.' });
  }
};