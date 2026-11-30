import { describe, expect, it } from "vitest";
import {
  GitHubRepoValidationError,
  parsePublicGitHubRepoUrl,
  verifyAndFetchGitHubRepoSnapshot,
  type GitHubHttpClient,
} from "./githubRepoService";

describe("githubRepoService", () => {
  it("normalizes valid public GitHub repository URLs", () => {
    expect(parsePublicGitHubRepoUrl("https://github.com/octocat/Hello-World.git/")).toEqual({
      owner: "octocat",
      repo: "Hello-World",
      canonicalUrl: "https://github.com/octocat/Hello-World",
    });
    expect(parsePublicGitHubRepoUrl("https://www.github.com/DevGrid-Org/mern_app")).toEqual({
      owner: "DevGrid-Org",
      repo: "mern_app",
      canonicalUrl: "https://github.com/DevGrid-Org/mern_app",
    });
  });

  it("rejects non-GitHub, non-HTTPS, credentialed, and SSRF-risk URLs", () => {
    const invalidUrls = [
      "",
      "http://github.com/octocat/repo",
      "https://gitlab.com/octocat/repo",
      "https://127.0.0.1/octocat/repo",
      "https://user:pass@github.com/octocat/repo",
      "https://github.com:8443/octocat/repo",
      "https://github.com/octocat/repo/tree/main",
      "https://github.com/octocat/repo?tab=readme",
      "https://github.com/octocat/..",
    ];

    for (const url of invalidUrls) {
      expect(() => parsePublicGitHubRepoUrl(url)).toThrow(GitHubRepoValidationError);
    }
  });

  it("captures branch and HEAD commit SHA for verified public repositories", async () => {
    const sha = "a".repeat(40);
    const mockHttp: GitHubHttpClient = {
      get: async <T = unknown>(url: string): Promise<{ data: T }> => {
        if (url.endsWith("/commits/main")) {
          return { data: { sha } as T };
        }
        return {
          data: {
            private: false,
            default_branch: "main",
            html_url: "https://github.com/octocat/ecommerce-app",
            description: "FS-0 project",
            language: "TypeScript",
            pushed_at: "2026-11-29T10:00:00Z",
          } as T,
        };
      },
    };

    const snapshot = await verifyAndFetchGitHubRepoSnapshot(
      "https://github.com/octocat/ecommerce-app",
      mockHttp,
    );

    expect(snapshot.verificationStatus).toBe("VERIFIED");
    expect(snapshot.branchName).toBe("main");
    expect(snapshot.commitSha).toBe(sha);
    expect(snapshot.canonicalUrl).toBe("https://github.com/octocat/ecommerce-app");
  });

  it("rejects private or missing (404) repositories", async () => {
    await expect(
      verifyAndFetchGitHubRepoSnapshot("https://github.com/octocat/secret", {
        get: async <T = unknown>(): Promise<{ data: T }> =>
          ({ data: { private: true, default_branch: "main" } as T }),
      }),
    ).rejects.toMatchObject({ code: "REPOSITORY_NOT_PUBLIC" });

    await expect(
      verifyAndFetchGitHubRepoSnapshot("https://github.com/octocat/missing", {
        get: async () => {
          throw { response: { status: 404 } };
        },
      }),
    ).rejects.toMatchObject({ code: "REPOSITORY_NOT_FOUND_OR_PRIVATE" });
  });

  it("falls back gracefully on GitHub API rate limit when strict mode is off", async () => {
    const previous = process.env.GITHUB_VERIFY_STRICT;
    delete process.env.GITHUB_VERIFY_STRICT;
    try {
      const snapshot = await verifyAndFetchGitHubRepoSnapshot("https://github.com/octocat/app", {
        get: async () => {
          throw { response: { status: 403 } };
        },
      });
      expect(snapshot.verificationStatus).toBe("UNVERIFIED_UNAVAILABLE");
      expect(snapshot.commitSha).toBeNull();
    } finally {
      if (previous !== undefined) process.env.GITHUB_VERIFY_STRICT = previous;
    }
  });
});
