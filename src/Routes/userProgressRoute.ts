import { Router } from 'express';
import { verifyAccessToken } from '../middlewares/authMiddleware';
import { getUserPathAndProgress } from '../Controller/userProgressController';
import { getMyProfile } from '../Controller/profileController';

const router = Router();

// Get the user's current path and progress status for each technology
router.get('/me/path', verifyAccessToken, getUserPathAndProgress);

// Get the authenticated learner's personal, learning, and peer profile summary
router.get('/me/profile', verifyAccessToken, getMyProfile);

export default router;
