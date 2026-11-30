import { Router } from 'express';
import roleAdminRouter from './admin/roleAdminRoute';
import pathAdminRouter from './admin/pathAdminRoute';
import assessmentAdminRouter from './admin/assessmentAdminRoute';
import projectAdminRouter from './admin/projectAdminRoute';

import { verifyAccessToken } from '../middlewares/authMiddleware';
import { adminAuth } from '../middlewares/adminAuthMiddleware';

const router = Router();

// Admin routes
const adminRouter = Router();
adminRouter.use('/roles', roleAdminRouter);
adminRouter.use('/paths', pathAdminRouter);
adminRouter.use('/assessments', assessmentAdminRouter);
adminRouter.use('/projects', projectAdminRouter);

// Protect all /api/admin routes
router.use('/', verifyAccessToken, adminAuth, adminRouter);

export default router;
