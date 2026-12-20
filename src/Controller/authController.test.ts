import { createHash, createHmac } from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    refreshToken: { findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock('../lib/prisma', () => ({ prisma: prismaMock }));

import { login, logout, refreshToken, signup } from './authController';
import { verifyAccessToken } from '../middlewares/authMiddleware';
import {
  allowNewSessionAfterRevocation,
  generateAccessToken,
  generateRefreshToken,
  JWT_REFRESH_SECRET,
} from '../utils/tokenUtils';

const createMockResponse = () => {
  const cookiesSet: Array<{ name: string; value: string; options: Record<string, unknown> }> = [];
  const res = {
    statusCode: 200,
    body: null as unknown,
    cookiesSet,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      res.body = payload;
      return res;
    },
    cookie(name: string, value: string, options: Record<string, unknown>) {
      cookiesSet.push({ name, value, options });
      return res;
    },
  };
  return res as unknown as Response & { statusCode: number; body: Record<string, unknown>; cookiesSet: typeof cookiesSet };
};

describe('authController refreshToken', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.refreshToken.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.refreshToken.updateMany.mockResolvedValue({ count: 0 });
    prismaMock.user.update.mockResolvedValue({});
  });

  it('uses the valid cookie candidate when shadowed by a stale revoked cookie on a legacy path', async () => {
    const user = { id: 'user-1', role: 'STUDENT', state: 'ONBOARDING_COMPLETED', isActive: true, studentProfile: null };
    const staleToken = generateRefreshToken({ id: user.id }, 'sid-stale');
    const validToken = generateRefreshToken({ id: user.id }, 'sid-valid');
    const validHash = await bcrypt.hash(createHash('sha256').update(validToken).digest('hex'), 10);

    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.refreshToken.findUnique.mockImplementation(({ where }: { where: { id: string } }) => {
      if (where.id === 'sid-stale') {
        return Promise.resolve({
          id: 'sid-stale',
          userId: user.id,
          hashedToken: 'old-hash',
          revoked: true,
          updatedAt: new Date(Date.now() - 60_000),
        });
      }
      return Promise.resolve({
        id: 'sid-valid',
        userId: user.id,
        hashedToken: validHash,
        revoked: false,
        updatedAt: new Date(),
      });
    });
    prismaMock.$transaction.mockResolvedValue([]);

    const req = {
      cookies: { jid: staleToken },
      headers: { cookie: `jid=${encodeURIComponent(staleToken)}; jid=${encodeURIComponent(validToken)}` },
    } as unknown as Request;
    const res = createMockResponse();

    await refreshToken(req, res);

    expect(res.statusCode).toBe(200);
    expect(typeof res.body.accessToken).toBe('string');
    expect(res.body.refreshToken).toBeUndefined();
    expect(prismaMock.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(res.cookiesSet.some((c) => c.options.path === '/api/auth' && c.value === '')).toBe(true);
    expect(res.cookiesSet.some((c) => c.options.path === '/' && c.value.length > 0)).toBe(true);
  });

  it('returns 409 REFRESH_RACE_RETRY without revoking sessions or clearing cookie within grace window', async () => {
    const user = { id: 'user-1', role: 'STUDENT', state: 'ONBOARDING_COMPLETED', isActive: true, studentProfile: null };
    const recentToken = generateRefreshToken({ id: user.id }, 'sid-recent');

    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.refreshToken.findUnique.mockResolvedValue({
      id: 'sid-recent',
      userId: user.id,
      hashedToken: 'hash',
      revoked: true,
      revokedReason: 'ROTATED',
      updatedAt: new Date(Date.now() - 1_000),
    });

    const req = {
      cookies: { jid: recentToken },
      headers: { cookie: `jid=${encodeURIComponent(recentToken)}` },
    } as unknown as Request;
    const res = createMockResponse();

    await refreshToken(req, res);

    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('REFRESH_RACE_RETRY');
    expect(prismaMock.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(res.cookiesSet).toHaveLength(0);
  });

  it('returns 409 REFRESH_RACE_RETRY on atomic rotation conflict without creating a second session', async () => {
    const user = { id: 'user-1', role: 'STUDENT', state: 'ONBOARDING_COMPLETED', isActive: true, studentProfile: null };
    const validToken = generateRefreshToken({ id: user.id }, 'sid-race');
    const validHash = `hmac-sha256:${createHmac('sha256', JWT_REFRESH_SECRET).update(validToken).digest('hex')}`;

    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.refreshToken.findUnique.mockResolvedValue({
      id: 'sid-race',
      userId: user.id,
      hashedToken: validHash,
      revoked: false,
      updatedAt: new Date(),
    });
    const tx = {
      refreshToken: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        create: vi.fn(),
      },
    };
    prismaMock.$transaction.mockImplementation((cb: (client: typeof tx) => Promise<unknown>) => cb(tx));

    const req = {
      cookies: { jid: validToken },
      headers: { cookie: `jid=${encodeURIComponent(validToken)}` },
    } as unknown as Request;
    const res = createMockResponse();

    await refreshToken(req, res);

    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('REFRESH_RACE_RETRY');
    expect(tx.refreshToken.create).not.toHaveBeenCalled();
    expect(res.cookiesSet).toHaveLength(0);
  });

  it('does not trigger TOKEN_COMPROMISED when replaying a LOGGED_OUT refresh token', async () => {
    const user = { id: 'user-logged-out', role: 'STUDENT', state: 'ONBOARDING_COMPLETED', isActive: true, studentProfile: null };
    const loggedOutToken = generateRefreshToken({ id: user.id }, 'sid-logged-out');

    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.refreshToken.findUnique.mockResolvedValue({
      id: 'sid-logged-out',
      userId: user.id,
      hashedToken: 'hash',
      revoked: true,
      revokedReason: 'LOGGED_OUT',
      updatedAt: new Date(Date.now() - 60_000),
    });

    const req = {
      cookies: { jid: loggedOutToken },
      headers: { cookie: `jid=${encodeURIComponent(loggedOutToken)}` },
    } as unknown as Request;
    const res = createMockResponse();

    await refreshToken(req, res);

    expect(res.statusCode).toBe(401);
    expect(res.body.code).toBe('SESSION_REVOKED');
    expect(prismaMock.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(res.cookiesSet.some((c) => c.name === 'jid' && c.value === '')).toBe(true);
  });

  it('does not clear the refresh cookie on transient 500 rotation failure', async () => {
    const user = { id: 'user-1', role: 'STUDENT', state: 'ONBOARDING_COMPLETED', isActive: true, studentProfile: null };
    const validToken = generateRefreshToken({ id: user.id }, 'sid-valid');
    const validHash = await bcrypt.hash(createHash('sha256').update(validToken).digest('hex'), 10);

    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.refreshToken.findUnique.mockResolvedValue({
      id: 'sid-valid',
      userId: user.id,
      hashedToken: validHash,
      revoked: false,
      updatedAt: new Date(),
    });
    prismaMock.$transaction.mockRejectedValue(new Error('DB temporarily unavailable'));

    const req = {
      cookies: { jid: validToken },
      headers: { cookie: `jid=${encodeURIComponent(validToken)}` },
    } as unknown as Request;
    const res = createMockResponse();

    await refreshToken(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body.code).toBe('ROTATION_FAILED');
    expect(res.cookiesSet).toHaveLength(0);
  });

  it('rejects body refreshToken when jid cookie is missing', async () => {
    const validToken = generateRefreshToken({ id: 'user-1' }, 'sid-body');

    const req = {
      cookies: {},
      headers: {},
      body: { refreshToken: validToken },
    } as unknown as Request;
    const res = createMockResponse();

    await refreshToken(req, res);

    expect(res.statusCode).toBe(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
    expect(prismaMock.refreshToken.findUnique).not.toHaveBeenCalled();
    expect(res.cookiesSet.some((c) => c.name === 'jid' && c.value === '')).toBe(true);
  });

  it('rejects cross-site refresh and logout requests based on Origin', async () => {
    const refreshRes = createMockResponse();
    await refreshToken(
      { cookies: {}, headers: { origin: 'https://evil.example' } } as unknown as Request,
      refreshRes,
    );
    expect(refreshRes.statusCode).toBe(403);
    expect(refreshRes.body.code).toBe('CSRF_ORIGIN_REJECTED');

    const logoutRes = createMockResponse();
    await logout(
      { cookies: {}, headers: { origin: 'https://evil.example' } } as unknown as Request,
      logoutRes,
    );
    expect(logoutRes.statusCode).toBe(403);
    expect(logoutRes.body.code).toBe('CSRF_ORIGIN_REJECTED');
  });

  it('immediately rejects access tokens for logged-out sessions (even via Bearer header when cookie absent)', async () => {
    const user = { id: 'user-logout', role: 'STUDENT' as const, state: 'ONBOARDING_COMPLETED' as const, studentProfile: null };
    const sid = 'sid-logout-1';
    const accessToken = generateAccessToken(user, sid);

    prismaMock.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    const req = {
      cookies: {},
      headers: { authorization: `Bearer ${accessToken}` },
    } as unknown as Request;
    const res = createMockResponse();

    await logout(req, res);
    expect(res.statusCode).toBe(200);
    expect(prismaMock.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { id: sid, revoked: false },
      data: { revoked: true, revokedReason: 'LOGGED_OUT' },
    });

    const next = vi.fn();
    const apiRes = createMockResponse();
    verifyAccessToken({ headers: { authorization: `Bearer ${accessToken}` } } as unknown as Request, apiRes, next);
    expect(apiRes.statusCode).toBe(401);
    expect(apiRes.body.code).toBe('SESSION_REVOKED');
    expect(next).not.toHaveBeenCalled();
  });

  it('immediately revokes existing user access tokens on compromised token reuse and allows rotated sessions after fresh login', async () => {
    const user = { id: 'user-compromised', role: 'STUDENT' as const, state: 'ONBOARDING_COMPLETED' as const, isActive: true, studentProfile: null };
    const compromisedSid = 'sid-compromised-old';
    const activeSid = 'sid-active-before-breach';
    const reusedRefresh = generateRefreshToken({ id: user.id }, compromisedSid);
    const activeAccessBeforeBreach = generateAccessToken(user, activeSid);

    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.refreshToken.findUnique.mockResolvedValue({
      id: compromisedSid,
      userId: user.id,
      hashedToken: 'hash',
      revoked: true,
      revokedReason: 'ROTATED',
      updatedAt: new Date(Date.now() - 60_000),
    });
    prismaMock.refreshToken.updateMany.mockResolvedValue({ count: 2 });

    const req = {
      cookies: { jid: reusedRefresh },
      headers: { cookie: `jid=${encodeURIComponent(reusedRefresh)}` },
    } as unknown as Request;
    const res = createMockResponse();

    await refreshToken(req, res);
    expect(res.statusCode).toBe(401);
    expect(res.body.code).toBe('TOKEN_COMPROMISED');

    const blockedNext = vi.fn();
    const blockedRes = createMockResponse();
    verifyAccessToken({ headers: { authorization: `Bearer ${activeAccessBeforeBreach}` } } as unknown as Request, blockedRes, blockedNext);
    expect(blockedRes.statusCode).toBe(401);
    expect(blockedRes.body.code).toBe('SESSION_REVOKED');
    expect(blockedNext).not.toHaveBeenCalled();

    const freshSid = 'sid-fresh-login';
    allowNewSessionAfterRevocation(user.id, freshSid);
    const freshRefresh = generateRefreshToken({ id: user.id }, freshSid);
    const freshHash = `hmac-sha256:${createHmac('sha256', JWT_REFRESH_SECRET).update(freshRefresh).digest('hex')}`;
    prismaMock.refreshToken.findUnique.mockResolvedValue({
      id: freshSid,
      userId: user.id,
      hashedToken: freshHash,
      revoked: false,
      updatedAt: new Date(),
    });
    const tx = {
      refreshToken: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockResolvedValue({}),
      },
    };
    prismaMock.$transaction.mockImplementation((cb: (client: typeof tx) => Promise<unknown>) => cb(tx));

    const rotatedRes = createMockResponse();
    await refreshToken(
      {
        cookies: { jid: freshRefresh },
        headers: { cookie: `jid=${encodeURIComponent(freshRefresh)}` },
      } as unknown as Request,
      rotatedRes,
    );
    expect(rotatedRes.statusCode).toBe(200);

    const rotatedAccess = String(rotatedRes.body.accessToken);
    const allowedNext = vi.fn();
    const allowedRes = createMockResponse();
    verifyAccessToken({ headers: { authorization: `Bearer ${rotatedAccess}` } } as unknown as Request, allowedRes, allowedNext);
    expect(allowedNext).toHaveBeenCalledTimes(1);
  });

  it('rejects refresh tokens that carry an OAuth purpose claim or invalid typ', async () => {
    const forgedOAuthLikeToken = jwt.sign(
      { sub: 'user-1', sid: 'sid-1', purpose: 'github_link' },
      JWT_REFRESH_SECRET,
      { expiresIn: '10m', algorithm: 'HS256' },
    );
    const res = createMockResponse();
    await refreshToken(
      { cookies: { jid: forgedOAuthLikeToken }, headers: {} } as unknown as Request,
      res,
    );
    expect(res.statusCode).toBe(401);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });
});

describe('authController signup and login validation & security', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ADMIN_REGISTRATION_KEY = 'super-secret-admin-key-value';
    prismaMock.refreshToken.updateMany.mockResolvedValue({ count: 0 });
  });

  it('validates signup payload types, normalizes email, and enforces adminKey', async () => {
    const badTypeRes = createMockResponse();
    await signup(
      { body: { fullName: 12345, email: 'test@example.com', password: 'password123' }, headers: {} } as unknown as Request,
      badTypeRes,
    );
    expect(badTypeRes.statusCode).toBe(400);

    const shortPassRes = createMockResponse();
    await signup(
      { body: { fullName: 'Alice', email: 'test@example.com', password: '123' }, headers: {} } as unknown as Request,
      shortPassRes,
    );
    expect(shortPassRes.statusCode).toBe(400);

    prismaMock.user.findFirst.mockResolvedValue(null);
    const badAdminRes = createMockResponse();
    await signup(
      {
        body: { fullName: 'Alice', email: 'Alice@Example.com', password: 'password123', adminKey: 'wrong' },
        headers: {},
      } as unknown as Request,
      badAdminRes,
    );
    expect(badAdminRes.statusCode).toBe(403);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it('maps concurrent duplicate email P2002 on signup to 409', async () => {
    prismaMock.user.findFirst.mockResolvedValue(null);
    prismaMock.user.create.mockRejectedValue({ code: 'P2002' });

    const res = createMockResponse();
    await signup(
      { body: { fullName: 'Alice Doe', email: 'Alice@Example.com', password: 'password123' }, headers: {} } as unknown as Request,
      res,
    );
    expect(res.statusCode).toBe(409);
  });

  it('prevents deactivated-account enumeration when wrong password is supplied on login', async () => {
    const passwordHash = await bcrypt.hash('correct-password-123', 10);
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'user-deactivated',
      email: 'deactivated@example.com',
      passwordHash,
      role: 'STUDENT',
      state: 'NEW_USER',
      isActive: false,
      studentProfile: null,
    });

    const wrongPassRes = createMockResponse();
    await login(
      { body: { email: 'Deactivated@Example.com', password: 'wrong-password' }, headers: {} } as unknown as Request,
      wrongPassRes,
    );
    expect(wrongPassRes.statusCode).toBe(401);
    expect(wrongPassRes.body.code).toBeUndefined();

    const rightPassRes = createMockResponse();
    await login(
      { body: { email: 'Deactivated@Example.com', password: 'correct-password-123' }, headers: {} } as unknown as Request,
      rightPassRes,
    );
    expect(rightPassRes.statusCode).toBe(403);
    expect(rightPassRes.body.code).toBe('ACCOUNT_DEACTIVATED');
  });
});
