import type { Request } from 'express';

const DEFAULT_DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
];

export const normalizeOrigin = (value: string): string => value.trim().replace(/\/+$/, '');

export const getConfiguredFrontendOrigins = (): string[] =>
  (process.env.FRONTEND_URL ?? '')
    .split(',')
    .map(normalizeOrigin)
    .filter(Boolean);

export const getAllowedOrigins = (): string[] => [
  ...DEFAULT_DEV_ORIGINS,
  ...getConfiguredFrontendOrigins(),
];

export const isAllowedOrigin = (origin: string | undefined): boolean => {
  if (!origin) return false;
  return getAllowedOrigins().includes(normalizeOrigin(origin));
};

/**
 * Validates browser-provided Origin / Referer / Sec-Fetch-Site headers on cookie-bearing
 * state-changing auth routes (refresh, logout) to block cross-site CSRF requests,
 * including when SameSite=None is used in cross-origin deployments.
 */
export const isSameOriginRequestAllowed = (req: Request): boolean => {
  const headers = req.headers ?? {};
  const originHeader = typeof headers.origin === 'string' ? headers.origin : undefined;
  if (originHeader) {
    return isAllowedOrigin(originHeader);
  }

  const refererHeader = typeof headers.referer === 'string' ? headers.referer : undefined;
  if (refererHeader) {
    try {
      const refererOrigin = new URL(refererHeader).origin;
      return isAllowedOrigin(refererOrigin);
    } catch {
      return false;
    }
  }

  const secFetchSite = typeof headers['sec-fetch-site'] === 'string' ? headers['sec-fetch-site'].toLowerCase() : '';
  if (secFetchSite === 'cross-site') {
    return false;
  }

  return true;
};
