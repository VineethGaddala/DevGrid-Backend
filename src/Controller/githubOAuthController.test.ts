import type { Request, Response } from "express";
import jwt from "jsonwebtoken";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: {
      findFirst: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock("../lib/prisma", () => ({
  prisma: prismaMock,
}));

import {
  disconnectGitHubAccount,
  handleGitHubOAuthCallbackWithClient as handleGitHubOAuthCallback,
  sanitizeOAuthRedirectPath,
  startGitHubOAuthLink,
  type GitHubOAuthHttpClient,
} from "./githubOAuthController";
import { OAUTH_STATE_SECRET } from "../utils/tokenUtils";

const createMockRes = () => {
  const cookies: Record<string, { value: string; options?: Record<string, unknown> | undefined }> = {};
  let clearedCookie: string | null = null;
  let redirectedTo: string | null = null;
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      res.body = payload;
      return res;
    },
    cookie(name: string, value: string, options?: Record<string, unknown>) {
      cookies[name] = { value, options };
      return res;
    },
    clearCookie(name: string) {
      clearedCookie = name;
      return res;
    },
    redirect(url: string) {
      redirectedTo = url;
      return res;
    },
  };
  return {
    res: res as unknown as Response,
    getStatus: () => res.statusCode,
    getBody: () => res.body as Record<string, unknown>,
    getCookies: () => cookies,
    getClearedCookie: () => clearedCookie,
    getRedirect: () => redirectedTo,
  };
};

describe("githubOAuthController", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.GITHUB_OAUTH_CLIENT_ID = "client-id-123";
    process.env.GITHUB_OAUTH_CLIENT_SECRET = "client-secret-456";
    process.env.FRONTEND_URL = "http://localhost:5173";
  });

  it("sanitizes OAuth redirect paths against open redirects", () => {
    expect(sanitizeOAuthRedirectPath("/path/projects/123")).toBe("/path/projects/123");
    expect(sanitizeOAuthRedirectPath("https://evil.com")).toBe("/profile");
    expect(sanitizeOAuthRedirectPath("//evil.com")).toBe("/profile");
    expect(sanitizeOAuthRedirectPath("/\\evil.com")).toBe("/profile");
    expect(sanitizeOAuthRedirectPath("")).toBe("/profile");
  });

  it("starts GitHub OAuth flow with signed state and CSRF nonce cookie", async () => {
    const mock = createMockRes();
    await startGitHubOAuthLink(
      {
        user: { sub: "user-1" },
        body: { redirectTo: "/path/projects/abc" },
      } as unknown as Request,
      mock.res,
    );

    expect(mock.getStatus()).toBe(200);
    const authorizeUrl = new URL(String(mock.getBody().authorizeUrl));
    expect(authorizeUrl.origin).toBe("https://github.com");
    expect(authorizeUrl.searchParams.get("client_id")).toBe("client-id-123");
    expect(authorizeUrl.searchParams.get("scope")).toBe("read:user user:email");

    const state = authorizeUrl.searchParams.get("state")!;
    const decoded = jwt.verify(state, OAUTH_STATE_SECRET) as { sub: string; nonce: string; redirectTo: string };
    expect(decoded.sub).toBe("user-1");
    expect(decoded.redirectTo).toBe("/path/projects/abc");
    expect(mock.getCookies().gh_oauth_nonce?.value).toBe(decoded.nonce);
  });

  it("rejects callbacks with mismatched CSRF nonce cookie", async () => {
    const state = jwt.sign(
      { sub: "user-1", nonce: "expected-nonce", redirectTo: "/profile", purpose: "github_link" },
      OAUTH_STATE_SECRET,
      { expiresIn: "10m" },
    );

    const mock = createMockRes();
    await handleGitHubOAuthCallback(
      {
        query: { state, code: "gh-code" },
        cookies: { gh_oauth_nonce: "wrong-nonce" },
      } as unknown as Request,
      mock.res,
    );

    expect(mock.getClearedCookie()).toBe("gh_oauth_nonce");
    expect(mock.getRedirect()).toBe("http://localhost:5173/profile?github=invalid_state");
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("rejects linking a GitHub account already owned by another DevGrid user", async () => {
    const state = jwt.sign(
      { sub: "user-1", nonce: "nonce-1", redirectTo: "/profile", purpose: "github_link" },
      OAUTH_STATE_SECRET,
      { expiresIn: "10m" },
    );
    prismaMock.user.findFirst.mockResolvedValue({ id: "other-user" });

    const mockHttp: GitHubOAuthHttpClient = {
      post: async <T = unknown>() => ({ data: { access_token: "gh-token" } as T }),
      get: async <T = unknown>(url: string): Promise<{ data: T }> => {
        if (url.endsWith("/user/emails")) {
          return { data: [{ email: "alice@example.com", verified: true }] as T };
        }
        return { data: { id: 777, login: "alice-dev", avatar_url: "https://avatars/alice" } as T };
      },
    };

    const mock = createMockRes();
    await handleGitHubOAuthCallback(
      {
        query: { state, code: "gh-code" },
        cookies: { gh_oauth_nonce: "nonce-1" },
      } as unknown as Request,
      mock.res,
      mockHttp,
    );

    expect(mock.getRedirect()).toBe("http://localhost:5173/profile?github=conflict");
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("stores verified GitHub login, id, and verified emails on valid callback and supports disconnect", async () => {
    const state = jwt.sign(
      { sub: "user-1", nonce: "nonce-2", redirectTo: "/path/projects/proj-1", purpose: "github_link" },
      OAUTH_STATE_SECRET,
      { expiresIn: "10m" },
    );
    prismaMock.user.findFirst.mockResolvedValue(null);
    prismaMock.user.update.mockResolvedValue({ id: "user-1" });

    const mockHttp: GitHubOAuthHttpClient = {
      post: async <T = unknown>() => ({ data: { access_token: "gh-token" } as T }),
      get: async <T = unknown>(url: string): Promise<{ data: T }> => {
        if (url.endsWith("/user/emails")) {
          return {
            data: [
              { email: "Alice@College.EDU", verified: true },
              { email: "unverified@spoof.com", verified: false },
            ] as T,
          };
        }
        return { data: { id: 888, login: "AliceDev", avatar_url: "https://avatars/888" } as T };
      },
    };

    const mock = createMockRes();
    await handleGitHubOAuthCallback(
      {
        query: { state, code: "gh-code" },
        cookies: { gh_oauth_nonce: "nonce-2" },
      } as unknown as Request,
      mock.res,
      mockHttp,
    );

    expect(mock.getRedirect()).toBe("http://localhost:5173/path/projects/proj-1?github=connected");
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "user-1" },
        data: expect.objectContaining({
          githubId: "888",
          githubLogin: "AliceDev",
          githubAvatarUrl: "https://avatars/888",
          githubVerifiedEmails: expect.arrayContaining([
            "alice@college.edu",
            "888+alicedev@users.noreply.github.com",
          ]),
        }),
      }),
    );
    const updateCall = prismaMock.user.update.mock.calls[0]?.[0] as { data: { githubVerifiedEmails: string[] } };
    expect(updateCall.data.githubVerifiedEmails).not.toContain("unverified@spoof.com");

    const disconnectMock = createMockRes();
    await disconnectGitHubAccount({ user: { sub: "user-1" } } as unknown as Request, disconnectMock.res);
    expect(disconnectMock.getStatus()).toBe(200);
    expect(disconnectMock.getBody()).toEqual({ connected: false });
  });
});
