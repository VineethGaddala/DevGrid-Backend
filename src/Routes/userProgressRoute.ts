import { Router } from 'express';
import { verifyAccessToken } from '../middlewares/authMiddleware';
import { getUserPathAndProgress, updateUserProgress } from '../Controller/userProgressController';
import { getMyProfile } from '../Controller/profileController';

const router = Router();

// Get the user's current path and progress status for each technology
router.get('/me/path', verifyAccessToken, getUserPathAndProgress);

// Get the authenticated learner's personal, learning, and peer profile summary
router.get('/me/profile', verifyAccessToken, getMyProfile);

// Mark a technology as complete and advance to the next one
router.post('/progress', verifyAccessToken, updateUserProgress);

export default router;
