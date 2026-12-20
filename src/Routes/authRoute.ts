import { Router } from 'express';
import { signup, login, logout, refreshToken } from '../Controller/authController';
import {
  disconnectGitHubAccount,
  handleGitHubOAuthCallback,
  startGitHubOAuthLink,
} from '../Controller/githubOAuthController';
import { verifyAccessToken } from '../middlewares/authMiddleware';
import {
  loginRateLimiter,
  logoutRateLimiter,
  oauthRateLimiter,
  refreshRateLimiter,
  signupRateLimiter,
} from '../middlewares/rateLimitMiddleware';

const router = Router();

router.post('/signup', signupRateLimiter, signup);
router.post('/login', loginRateLimiter, login);
router.post('/logout', logoutRateLimiter, logout);
router.post('/refresh', refreshRateLimiter, refreshToken);

router.post('/github/start', verifyAccessToken, oauthRateLimiter, startGitHubOAuthLink);
router.get('/github/callback', oauthRateLimiter, handleGitHubOAuthCallback);
router.delete('/github/disconnect', verifyAccessToken, oauthRateLimiter, disconnectGitHubAccount);

export default router;
