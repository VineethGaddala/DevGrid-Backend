import { Router } from 'express';
import { signup, login, logout, refreshToken } from '../Controller/authController';
import {
  disconnectGitHubAccount,
  handleGitHubOAuthCallback,
  startGitHubOAuthLink,
} from '../Controller/githubOAuthController';
import { verifyAccessToken } from '../middlewares/authMiddleware';

const router = Router();

router.post('/signup', signup);
router.post('/login', login);
router.post('/logout', logout);
router.post('/refresh', refreshToken);

router.post('/github/start', verifyAccessToken, startGitHubOAuthLink);
router.get('/github/callback', handleGitHubOAuthCallback);
router.delete('/github/disconnect', verifyAccessToken, disconnectGitHubAccount);

export default router;