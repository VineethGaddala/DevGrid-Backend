import { Request, Response, NextFunction } from 'express';

export const adminAuth = (req: Request, res: Response, next: NextFunction) => {
  // This assumes `verifyAccessToken` middleware has already run and attached `req.user`
  if (!req.user) {
    return res.status(401).json({ message: 'Authentication required.', code: 'UNAUTHENTICATED', details: {} });
  }

  if (req.user.role !== 'ADMIN') {
    return res.status(403).json({ message: 'Forbidden: Administrator access required.', code: 'ADMIN_REQUIRED', details: {} });
  }

  next();
};
