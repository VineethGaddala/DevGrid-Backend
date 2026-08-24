import express, { type Request, type Response } from 'express';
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

const app = express();
const PORT = process.env.PORT || 5000;

const allowedOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173'];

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

app.use(express.json());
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

app.get('/', (req: Request, res: Response) => {
    res.json({ message: 'TypeScript backend server is running successfully!' });
});

app.listen(PORT, () => {
  console.log(`Server is operating live on: http://localhost:${PORT}`);
});
