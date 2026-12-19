import { createHash } from 'crypto';
import bcrypt from 'bcryptjs';
import type { Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn() },
    refreshToken: { findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock('../lib/prisma', () => ({ prisma: prismaMock }));

import { refreshToken } from './authController';
import { generateRefreshToken } from '../utils/tokenUtils';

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
});
