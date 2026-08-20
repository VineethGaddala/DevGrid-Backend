import { Router } from 'express';
import { verifyAccessToken } from '../middlewares/authMiddleware';
import { getUserPathAndProgress, updateUserProgress } from '../Controller/userProgressController';

const router = Router();

// Get the user's current path and progress status for each technology
router.get('/me/path', verifyAccessToken, getUserPathAndProgress);

// Mark a technology as complete and advance to the next one
router.post('/progress', verifyAccessToken, updateUserProgress);

export default router;