import { randomUUID } from "crypto";
import axios from "axios";
import type { Request, Response } from "express";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { prisma } from "../lib/prisma";
import { JWT_ALGORITHM, OAUTH_STATE_SECRET } from "../utils/tokenUtils";

const OAUTH_NONCE_COOKIE = "gh_oauth_nonce";
const OAUTH_STATE_TTL_SECONDS = 10 * 60;

interface GitHubOAuthStatePayload extends JwtPayload {
  sub: string;
  nonce: string;
  redirectTo: string;
  purpose: "github_link";
}

export interface GitHubOAuthHttpClient {
  post: <T = unknown>(
    url: string,
    body: Record<string, unknown>,
    config: { headers: Record<string, string>; timeout: number },
  ) => Promise<{ data: T }>;
  get: <T = unknown>(
    url: string,
    config: { headers: Record<string, string>; timeout: number },
  ) => Promise<{ data: T }>;
}

const defaultHttpClient: GitHubOAuthHttpClient = axios;

const getPrimaryFrontendOrigin = (): string => {
  const raw = (process.env.FRONTEND_URL ?? "")
    .split(",")
    .map((item) => item.trim().replace(/\/+$/, ""))
    .filter(Boolean)[0];
  return raw || "http://localhost:5173";
};

const getCallbackUrl = (): string =>
  process.env.GITHUB_OAUTH_CALLBACK_URL?.trim() || `${getPrimaryFrontendOrigin()}/api/auth/github/callback`;

export const sanitizeOAuthRedirectPath = (raw: unknown): string => {
  if (typeof raw !== "string") return "/profile";
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 300) return "/profile";
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return "/profile";
  }
  return trimmed;
};

const appendQueryStatus = (basePath: string, status: string): string => {
  const separator = basePath.includes("?") ? "&" : "?";
  return `${getPrimaryFrontendOrigin()}${basePath}${separator}github=${encodeURIComponent(status)}`;
};

const nonceCookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
});

const getOAuthCredentials = () => {
  const clientId = process.env.GITHUB_OAUTH_CLIENT_ID?.trim() || "";
  const clientSecret = process.env.GITHUB_OAUTH_CLIENT_SECRET?.trim() || "";
  return { clientId, clientSecret };
};

export interface VerifiedGitHubIdentity {
  githubId: string;
  githubLogin: string;
  githubAvatarUrl: string | null;
  verifiedEmails: string[];
}

export const exchangeCodeAndFetchGitHubIdentity = async (
  code: string,
  clientId: string,
  clientSecret: string,
  callbackUrl: string,
  httpClient: GitHubOAuthHttpClient = defaultHttpClient,
): Promise<VerifiedGitHubIdentity> => {
  const tokenRes = await httpClient.post<{ access_token?: string; error?: string; error_description?: string }>(
    "https://github.com/login/oauth/access_token",
    {
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: callbackUrl,
    },
    {
      headers: {
        Accept: "application/json",
        "User-Agent": "DevGrid-GitHub-OAuth",
      },
      timeout: 8000,
    },
  );

  const accessToken = tokenRes.data?.access_token?.trim();
  if (!accessToken) {
    throw new Error(tokenRes.data?.error_description || tokenRes.data?.error || "GitHub did not return an access token.");
  }

  const authHeaders = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${accessToken}`,
    "User-Agent": "DevGrid-GitHub-OAuth",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  const userRes = await httpClient.get<{
    id?: number | string;
    login?: string;
    avatar_url?: string | null;
    email?: string | null;
  }>("https://api.github.com/user", {
    headers: authHeaders,
    timeout: 8000,
  });

  const rawId = userRes.data?.id;
  const login = typeof userRes.data?.login === "string" ? userRes.data.login.trim() : "";
  if ((typeof rawId !== "number" && typeof rawId !== "string") || !String(rawId).trim() || !login) {
    throw new Error("GitHub user profile did not contain a valid ID and login.");
  }
  const githubId = String(rawId).trim();

  const verifiedEmailSet = new Set<string>();
  verifiedEmailSet.add(`${githubId}+${login.toLowerCase()}@users.noreply.github.com`);
  verifiedEmailSet.add(`${login.toLowerCase()}@users.noreply.github.com`);

  try {
    const emailsRes = await httpClient.get<
      Array<{ email?: string; verified?: boolean; primary?: boolean }>
    >("https://api.github.com/user/emails", {
      headers: authHeaders,
      timeout: 8000,
    });
    if (Array.isArray(emailsRes.data)) {
      for (const entry of emailsRes.data) {
        if (entry?.verified === true && typeof entry.email === "string" && entry.email.trim()) {
          verifiedEmailSet.add(entry.email.trim().toLowerCase());
        }
      }
    }
  } catch {
    // Non-fatal: login + noreply emails are still available even if /user/emails fails.
  }

  return {
    githubId,
    githubLogin: login,
    githubAvatarUrl: typeof userRes.data?.avatar_url === "string" ? userRes.data.avatar_url : null,
    verifiedEmails: [...verifiedEmailSet],
  };
};

export const startGitHubOAuthLink = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) {
    return res.status(401).json({ message: "Authentication required.", code: "UNAUTHENTICATED", details: {} });
  }

  const { clientId, clientSecret } = getOAuthCredentials();
  if (!clientId || !clientSecret) {
    return res.status(503).json({
      message: "GitHub OAuth is not configured on the server yet.",
      code: "GITHUB_OAUTH_NOT_CONFIGURED",
      details: {},
    });
  }

  const redirectTo = sanitizeOAuthRedirectPath(req.body?.redirectTo);
  const nonce = randomUUID();
  const state = jwt.sign(
    {
      sub: userId,
      nonce,
      redirectTo,
      purpose: "github_link",
    },
    OAUTH_STATE_SECRET,
    { expiresIn: OAUTH_STATE_TTL_SECONDS, algorithm: JWT_ALGORITHM },
  );

  res.cookie(OAUTH_NONCE_COOKIE, nonce, {
    ...nonceCookieOptions(),
    maxAge: OAUTH_STATE_TTL_SECONDS * 1000,
  });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getCallbackUrl(),
    scope: "read:user user:email",
    state,
  });

  return res.json({
    authorizeUrl: `https://github.com/login/oauth/authorize?${params.toString()}`,
  });
};

export const handleGitHubOAuthCallbackWithClient = async (
  req: Request,
  res: Response,
  httpClient: GitHubOAuthHttpClient = defaultHttpClient,
) => {
  const rawState = typeof req.query.state === "string" ? req.query.state : "";
  const rawCode = typeof req.query.code === "string" ? req.query.code : "";
  const oauthError = typeof req.query.error === "string" ? req.query.error : "";
  const cookieNonce = typeof req.cookies?.[OAUTH_NONCE_COOKIE] === "string" ? req.cookies[OAUTH_NONCE_COOKIE] : "";

  res.clearCookie(OAUTH_NONCE_COOKIE, nonceCookieOptions());

  let statePayload: GitHubOAuthStatePayload;
  try {
    statePayload = jwt.verify(rawState, OAUTH_STATE_SECRET, {
      algorithms: [JWT_ALGORITHM],
    }) as GitHubOAuthStatePayload;
  } catch {
    return res.redirect(appendQueryStatus("/profile", "invalid_state"));
  }

  const safeRedirect = sanitizeOAuthRedirectPath(statePayload.redirectTo);

  if (
    statePayload.purpose !== "github_link"
    || !statePayload.sub
    || !statePayload.nonce
    || !cookieNonce
    || statePayload.nonce !== cookieNonce
  ) {
    return res.redirect(appendQueryStatus(safeRedirect, "invalid_state"));
  }

  if (oauthError) {
    return res.redirect(appendQueryStatus(safeRedirect, oauthError === "access_denied" ? "cancelled" : "error"));
  }

  if (!rawCode) {
    return res.redirect(appendQueryStatus(safeRedirect, "error"));
  }

  const { clientId, clientSecret } = getOAuthCredentials();
  if (!clientId || !clientSecret) {
    return res.redirect(appendQueryStatus(safeRedirect, "error"));
  }

  try {
    const identity = await exchangeCodeAndFetchGitHubIdentity(
      rawCode,
      clientId,
      clientSecret,
      getCallbackUrl(),
      httpClient,
    );

    const existingOwner = await prisma.user.findFirst({
      where: {
        githubId: identity.githubId,
        id: { not: statePayload.sub },
      },
      select: { id: true },
    });

    if (existingOwner) {
      return res.redirect(appendQueryStatus(safeRedirect, "conflict"));
    }

    await prisma.user.update({
      where: { id: statePayload.sub },
      data: {
        githubId: identity.githubId,
        githubLogin: identity.githubLogin,
        githubAvatarUrl: identity.githubAvatarUrl,
        githubVerifiedEmails: identity.verifiedEmails,
        githubConnectedAt: new Date(),
      },
    });

    return res.redirect(appendQueryStatus(safeRedirect, "connected"));
  } catch (error) {
    console.error("GitHub OAuth callback failed:", error);
    return res.redirect(appendQueryStatus(safeRedirect, "error"));
  }
};

export const handleGitHubOAuthCallback = (req: Request, res: Response) =>
  handleGitHubOAuthCallbackWithClient(req, res);

export const disconnectGitHubAccount = async (req: Request, res: Response) => {
  const userId = req.user?.sub;
  if (!userId) {
    return res.status(401).json({ message: "Authentication required.", code: "UNAUTHENTICATED", details: {} });
  }

  try {
    await prisma.user.update({
      where: { id: userId },
      data: {
        githubId: null,
        githubLogin: null,
        githubAvatarUrl: null,
        githubVerifiedEmails: [],
        githubConnectedAt: null,
      },
    });
    return res.json({ connected: false });
  } catch (error) {
    console.error("Failed to disconnect GitHub account:", error);
    return res.status(500).json({ message: "Could not disconnect GitHub account.", code: "GITHUB_DISCONNECT_FAILED", details: {} });
  }
};
