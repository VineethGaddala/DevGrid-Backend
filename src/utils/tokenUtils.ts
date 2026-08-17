import jwt from 'jsonwebtoken';
import { Response } from 'express';
import { User, StudentProfile } from '../generated/prisma/client'; // Adjust path if necessary

// Define a more specific User type that includes the studentProfile relation
type UserWithProfile = User & {
  studentProfile?: StudentProfile | null;
};

const JWT_SECRET = process.env.JWT_SECRET || 'supersecretjwtkey';
const JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'supersecretjwtrefreshkey';

const ACCESS_TOKEN_EXPIRATION = '15m'; // Short-lived access token
const REFRESH_TOKEN_EXPIRATION_DAYS = 7;

export interface AccessTokenPayload {
  sub: string;
  role: string;
  sid: string;
  state: "NEW_USER"| "ROLE_CHOSEN" | "ONBOARDING_COMPLETED";
  techRole: string | null;
}

interface RefreshTokenPayload {
  sub: string;
  sid: string; 
}

export const generateAccessToken = (user: UserWithProfile, sessionId: string): string => {
  const payload: AccessTokenPayload = {
    sub: user.id,
    role: user.role,
    sid: sessionId,
    state: user.state,
    techRole: user.studentProfile?.careerPath ?? null,
  };
  return jwt.sign(payload, JWT_SECRET, { expiresIn: ACCESS_TOKEN_EXPIRATION });
};

export const generateRefreshToken = (user: User, sessionId: string): string => {
  const payload: RefreshTokenPayload = { sub: user.id, sid: sessionId };
  return jwt.sign(payload, JWT_REFRESH_SECRET, {
    expiresIn: `${REFRESH_TOKEN_EXPIRATION_DAYS}d`,
  });
};

export const sendRefreshToken = (res: Response, token: string) => {
  res.cookie('jid', token, {
    httpOnly: true, 
    secure: process.env.NODE_ENV === 'production', // Only send over HTTPS in production
    sameSite: 'strict', // Helps mitigate CSRF attacks
    path: '/api/auth/refresh', 
    maxAge: REFRESH_TOKEN_EXPIRATION_DAYS * 24 * 60 * 60 * 1000,
  });
};

export const clearRefreshToken = (res: Response) => {
  res.cookie("jid", "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/api/auth/refresh",
    expires: new Date(0), // Expire the cookie immediately
  });
};
