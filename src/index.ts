import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';

import authRoute from './Routes/authRoute';
import roleRouter from './Routes/roleRoute';
import adminRouter from './Routes/index';
import userRouter from './Routes/userProgressRoute';
import pathRouter from './Routes/pathsRoute';
import peerRouter from './Routes/peerRoute';
import notificationRouter from './Routes/notificationRoute';
import pushRouter from './Routes/pushRoute';
import assessmentRouter from './Routes/assessmentRoute';
import assessmentStageAttemptRouter from './Routes/assessmentStageAttemptRoute';
import projectRouter from './Routes/projectRoute';
import { verifyAccessToken } from './middlewares/authMiddleware';
import { adminAuth } from './middlewares/adminAuthMiddleware';
import { processOutboxBatch } from './services/notificationService';
import { pruneExpiredRateLimits } from './services/rateLimitService';
import { pruneStaleTokens } from './Controller/authController';
import { isAllowedOrigin } from './utils/originUtils';
import { syncRevocationCachesFromDb } from './utils/tokenUtils';

const app = express();
const PORT = process.env.PORT || 5000;
const OUTBOX_INTERVAL_MS = 15_000;
const REVOCATION_SYNC_INTERVAL_MS = 30_000;
let outboxRunInProgress = false;

app.disable('x-powered-by');

const trustProxyConfig = process.env.TRUST_PROXY?.trim();
if (trustProxyConfig) {
  const numericHops = Number(trustProxyConfig);
  app.set('trust proxy', Number.isInteger(numericHops) && numericHops >= 0 ? numericHops : trustProxyConfig === 'true');
} else if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

const runOutboxOnce = async () => {
  if (outboxRunInProgress) return false;

  outboxRunInProgress = true;
  try {
    await processOutboxBatch(10);
    return true;
  } finally {
    outboxRunInProgress = false;
  }
};

app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  next();
});

app.use(
  cors({
    origin: (origin: string | undefined, callback: (error: Error | null, allow?: boolean) => void) => {
      if (!origin || isAllowedOrigin(origin)) {
        callback(null, true);
        return;
      }

      callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  }),
);

app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());

app.post('/admin/outbox/process', verifyAccessToken, adminAuth, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const started = await runOutboxOnce();
    res.status(started ? 200 : 409).json({
      message: started ? 'Outbox job processing completed.' : 'Outbox job processing is already in progress.',
    });
  } catch (error) {
    next(error);
  }
});

// Connect auth routes
app.use('/auth', authRoute);
app.use('/roles', roleRouter);
app.use('/admin', adminRouter);
app.use('/users', userRouter);
app.use('/paths', pathRouter);
app.use('/peers', peerRouter);
app.use('/notifications', notificationRouter);
app.use('/push', pushRouter);
app.use('/assessments', assessmentRouter);
app.use('/assessment-stage-attempts', assessmentStageAttemptRouter);
app.use('/projects', projectRouter);

app.get('/', (_req: Request, res: Response) => {
  res.json({ message: 'TypeScript backend server is running successfully!' });
});

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error && typeof error === 'object' && 'type' in error && error.type === 'entity.too.large') {
    return res.status(413).json({ message: 'Request payload is too large. Transcript uploads are limited to 2 MB.', code: 'PAYLOAD_TOO_LARGE', details: {} });
  }
  console.error('Unhandled API error:', error);
  res.status(500).json({ message: 'Internal server error.', code: 'INTERNAL_SERVER_ERROR', details: {} });
});

app.listen(PORT, () => {
  console.log(`Server is operating live on: http://localhost:${PORT}`);
  void syncRevocationCachesFromDb();

  setInterval(() => {
    void runOutboxOnce().catch((error) => {
      console.error('Scheduled outbox run failed:', error);
    });
  }, OUTBOX_INTERVAL_MS);

  const revocationSyncTimer = setInterval(() => {
    void syncRevocationCachesFromDb();
  }, REVOCATION_SYNC_INTERVAL_MS);
  revocationSyncTimer.unref();

  setInterval(() => {
    void pruneStaleTokens().catch((error) => {
      console.error('Scheduled token pruning failed:', error);
    });
    void pruneExpiredRateLimits().catch((error) => {
      console.error('Scheduled rate-limit pruning failed:', error);
    });
  }, 60 * 60 * 1000);
});
