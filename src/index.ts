import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser'

import authRoute from './Routes/authRoute';
import roleRouter from './Routes/roleRoute';
import adminRouter from './Routes/index'
import userRouter from './Routes/userProgressRoute'
import pathRouter from './Routes/pathsRoute'
import peerRouter from './Routes/peerRoute'
import notificationRouter from './Routes/notificationRoute'
import pushRouter from './Routes/pushRoute'
import assessmentRouter from './Routes/assessmentRoute'
import assessmentStageAttemptRouter from './Routes/assessmentStageAttemptRoute'

const app = express();
const PORT = process.env.PORT || 5000;

const allowedOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  process.env.FRONTEND_URL,
].filter(Boolean) as string[];

app.use(
  cors({
    origin: (origin: string | undefined, callback: (error: Error | null, allow?: boolean) => void) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }

      callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

app.use(express.json({ limit: '2mb' }));
app.use(cookieParser()); 

// Connect auth routes
app.use('/auth', authRoute);
app.use('/roles', roleRouter)
app.use('/admin', adminRouter)
app.use('/users', userRouter)
app.use('/paths', pathRouter)
app.use('/peers', peerRouter)
app.use('/notifications', notificationRouter)
app.use('/push', pushRouter)
app.use('/assessments', assessmentRouter)
app.use('/assessment-stage-attempts', assessmentStageAttemptRouter)

app.get('/', (req: Request, res: Response) => {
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
});
