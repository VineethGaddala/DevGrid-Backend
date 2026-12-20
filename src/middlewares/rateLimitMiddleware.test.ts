import type { Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    $queryRaw: vi.fn(),
  },
}));

vi.mock('../lib/prisma', () => ({ prisma: prismaMock }));

import { resetInMemoryRateLimits } from '../services/rateLimitService';
import { createRateLimiter } from './rateLimitMiddleware';

const createMockRes = () => {
  const headers: Record<string, string> = {};
  const res = {
    statusCode: 200,
    body: null as unknown,
    headers,
    setHeader(name: string, value: string) {
      headers[name] = value;
      return res;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      res.body = payload;
      return res;
    },
  };
  return res as unknown as Response & { statusCode: number; body: Record<string, unknown>; headers: typeof headers };
};

describe('rateLimitMiddleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetInMemoryRateLimits();
  });

  it('returns 429 RATE_LIMITED with Retry-After once DB bucket count exceeds limit', async () => {
    const resetAt = new Date(Date.now() + 60_000);
    prismaMock.$queryRaw
      .mockResolvedValueOnce([{ count: 1, resetAt }])
      .mockResolvedValueOnce([{ count: 2, resetAt }])
      .mockResolvedValueOnce([{ count: 3, resetAt }]);

    const limiter = createRateLimiter([
      { namespace: 'test:ip', limit: 2, windowMs: 60_000, message: 'Slow down.' },
    ]);

    const req = { ip: '203.0.113.5', headers: {} } as unknown as Request;
    const next1 = vi.fn();
    await limiter(req, createMockRes(), next1);
    expect(next1).toHaveBeenCalledTimes(1);

    const next2 = vi.fn();
    await limiter(req, createMockRes(), next2);
    expect(next2).toHaveBeenCalledTimes(1);

    const res3 = createMockRes();
    const next3 = vi.fn();
    await limiter(req, res3, next3);
    expect(next3).not.toHaveBeenCalled();
    expect(res3.statusCode).toBe(429);
    expect(res3.body.code).toBe('RATE_LIMITED');
    expect(Number(res3.headers['Retry-After'])).toBeGreaterThan(0);
  });

  it('falls back to bounded in-memory rate limiting when Postgres query fails', async () => {
    prismaMock.$queryRaw.mockRejectedValue(new Error('DB down'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const limiter = createRateLimiter([
      { namespace: 'test:fallback', limit: 1, windowMs: 60_000, message: 'Too many requests.' },
    ]);

    const req = { ip: '203.0.113.9', headers: {} } as unknown as Request;
    const next1 = vi.fn();
    await limiter(req, createMockRes(), next1);
    expect(next1).toHaveBeenCalledTimes(1);

    const res2 = createMockRes();
    const next2 = vi.fn();
    await limiter(req, res2, next2);
    expect(next2).not.toHaveBeenCalled();
    expect(res2.statusCode).toBe(429);
    expect(res2.body.code).toBe('RATE_LIMITED');

    warnSpy.mockRestore();
  });
});
