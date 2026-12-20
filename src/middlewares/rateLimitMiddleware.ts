import { createHash } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { consumeRateLimit } from '../services/rateLimitService';

interface RateLimitRuleOptions {
  namespace: string;
  limit: number;
  windowMs: number;
  message: string;
  keyGenerator?: (req: Request) => string | null;
}

const getClientIp = (req: Request): string => {
  if (typeof req.ip === 'string' && req.ip.trim()) {
    return req.ip.trim();
  }
  const socketAddr = req.socket?.remoteAddress;
  return typeof socketAddr === 'string' && socketAddr.trim() ? socketAddr.trim() : 'unknown';
};

const hashIdentifier = (value: string): string =>
  createHash('sha256').update(value).digest('hex').slice(0, 32);

export const createRateLimiter = (rules: RateLimitRuleOptions[]) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      for (const rule of rules) {
        const identifier = rule.keyGenerator ? rule.keyGenerator(req) : getClientIp(req);
        if (!identifier) continue;

        const key = `${rule.namespace}:${hashIdentifier(identifier)}`;
        const result = await consumeRateLimit(key, rule.limit, rule.windowMs);

        res.setHeader('X-RateLimit-Limit', String(rule.limit));
        res.setHeader('X-RateLimit-Remaining', String(result.remaining));

        if (!result.allowed) {
          res.setHeader('Retry-After', String(result.retryAfterSeconds));
          return res.status(429).json({
            message: rule.message,
            code: 'RATE_LIMITED',
            details: { retryAfterSeconds: result.retryAfterSeconds },
          });
        }
      }

      next();
    } catch (error) {
      next(error);
    }
  };

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;

export const loginRateLimiter = createRateLimiter([
  {
    namespace: 'auth:login:ip',
    limit: 25,
    windowMs: FIFTEEN_MINUTES_MS,
    message: 'Too many login attempts from this IP. Please try again later.',
  },
  {
    namespace: 'auth:login:account',
    limit: 10,
    windowMs: FIFTEEN_MINUTES_MS,
    message: 'Too many login attempts for this account. Please try again later.',
    keyGenerator: (req) => {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      return email ? `${getClientIp(req)}:${email}` : null;
    },
  },
]);

export const signupRateLimiter = createRateLimiter([
  {
    namespace: 'auth:signup:ip',
    limit: 10,
    windowMs: ONE_HOUR_MS,
    message: 'Too many signup attempts from this IP. Please try again later.',
  },
  {
    namespace: 'auth:signup:admin_key',
    limit: 5,
    windowMs: ONE_HOUR_MS,
    message: 'Too many administrator registration attempts. Please try again later.',
    keyGenerator: (req) => (req.body?.adminKey !== undefined && req.body?.adminKey !== '' ? getClientIp(req) : null),
  },
]);

export const refreshRateLimiter = createRateLimiter([
  {
    namespace: 'auth:refresh:ip',
    limit: 60,
    windowMs: FIFTEEN_MINUTES_MS,
    message: 'Too many session refresh requests. Please try again shortly.',
  },
]);

export const logoutRateLimiter = createRateLimiter([
  {
    namespace: 'auth:logout:ip',
    limit: 60,
    windowMs: FIFTEEN_MINUTES_MS,
    message: 'Too many logout requests. Please try again shortly.',
  },
]);

export const oauthRateLimiter = createRateLimiter([
  {
    namespace: 'auth:github_oauth:ip',
    limit: 30,
    windowMs: FIFTEEN_MINUTES_MS,
    message: 'Too many GitHub OAuth requests. Please try again shortly.',
  },
]);

export const projectSubmissionRateLimiter = createRateLimiter([
  {
    namespace: 'project:submit:user',
    limit: 15,
    windowMs: FIFTEEN_MINUTES_MS,
    message: 'Too many project submission requests. Please wait before trying again.',
    keyGenerator: (req) => (req.user?.sub ? `user:${req.user.sub}` : getClientIp(req)),
  },
]);

export const adminRetryRateLimiter = createRateLimiter([
  {
    namespace: 'admin:retry:submission',
    limit: 10,
    windowMs: FIFTEEN_MINUTES_MS,
    message: 'Too many retry requests for this submission. Please wait before retrying again.',
    keyGenerator: (req) => {
      const id = typeof req.params?.submissionId === 'string' ? req.params.submissionId : '';
      return id ? `${req.user?.sub ?? getClientIp(req)}:${id}` : getClientIp(req);
    },
  },
]);

export const assessmentGenerationRateLimiter = createRateLimiter([
  {
    namespace: 'admin:assessment_gen:assessment',
    limit: 6,
    windowMs: FIFTEEN_MINUTES_MS,
    message: 'Too many generation requests for this assessment. Please wait before retrying.',
    keyGenerator: (req) => {
      const id = typeof req.params?.assessmentId === 'string' ? req.params.assessmentId : '';
      return id ? `${req.user?.sub ?? getClientIp(req)}:${id}` : getClientIp(req);
    },
  },
]);
