import { describe, expect, it } from "vitest";
import {
  fetchGitHubActionsEvidence,
  fetchGitHubCommitDetail,
  fetchGitHubCompare,
  fetchGitHubRawFile,
  fetchGitHubRepoCommits,
  fetchGitHubRepoDetail,
  fetchGitHubRepoTree,
  GitHubFetchError,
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

  it("fetches commit-pinned repo tree blobs and treats empty repo (409) as empty list", async () => {
    const sha = "b".repeat(40);
    const treeResult = await fetchGitHubRepoTree("octocat", "app", sha, {
      get: async <T = unknown>() => ({
        data: {
          truncated: false,
          tree: [
            { path: "src", type: "tree", size: 0 },
            { path: "README.md", type: "blob", size: 420 },
            { path: "src/index.ts", type: "blob", size: 950 },
          ],
        } as T,
      }),
    });

    expect(treeResult.truncated).toBe(false);
    expect(treeResult.entries).toEqual([
      { path: "README.md", size: 420 },
      { path: "src/index.ts", size: 950 },
    ]);

    const emptyResult = await fetchGitHubRepoTree("octocat", "empty", sha, {
      get: async () => {
        throw { response: { status: 409 } };
      },
    });
    expect(emptyResult).toEqual({ entries: [], truncated: false });

    await expect(
      fetchGitHubRepoTree("octocat", "app", sha, {
        get: async () => {
          throw { response: { status: 429 } };
        },
      }),
    ).rejects.toBeInstanceOf(GitHubFetchError);
  });

  it("fetches raw files with binary skipping, truncation, and GitHub Actions evidence", async () => {
    const sha = "c".repeat(40);
    const longFile = await fetchGitHubRawFile("octocat", "app", sha, "src/App.tsx", 10, {
      get: async <T = unknown>() => ({ data: "0123456789abcdef" as T }),
    });
    expect(longFile.truncated).toBe(true);
    expect(longFile.content).toContain("0123456789");
    expect(longFile.content).toContain("truncated");

    const binaryFile = await fetchGitHubRawFile("octocat", "app", sha, "logo.png", 100, {
      get: async <T = unknown>() => ({ data: "PNG\u0000binary" as T }),
    });
    expect(binaryFile.content).toBeNull();
    expect(binaryFile.skippedReason).toBe("binary_file");

    const actions = await fetchGitHubActionsEvidence("octocat", "app", sha, {
      get: async <T = unknown>() => ({
        data: {
          total_count: 1,
          workflow_runs: [{ name: "CI", status: "completed", conclusion: "success", html_url: "https://github.com/octocat/app/actions/runs/1" }],
        } as T,
      }),
    });
    expect(actions.checked).toBe(true);
    expect(actions.hasSuccessfulRun).toBe(true);
    expect(actions.runs[0]?.name).toBe("CI");
  });

  it("fetches repo fork metadata, bounded commits, commit stats, and fork comparison", async () => {
    const sha = "e".repeat(40);
    const mockHttp: GitHubHttpClient = {
      get: async <T = unknown>(url: string): Promise<{ data: T }> => {
        if (url.includes("/compare/")) {
          return { data: { status: "identical", ahead_by: 0, behind_by: 3, total_commits: 0 } as T };
        }
        if (url.includes("/commits?")) {
          return {
            data: [
              {
                sha,
                author: { login: "octocat" },
                committer: { login: "octocat" },
                commit: {
                  message: "Initial commit",
                  author: { name: "Octocat", email: "octocat@github.com", date: "2026-12-18T00:00:00Z" },
                  committer: { name: "Octocat", email: "octocat@github.com", date: "2026-12-18T00:00:00Z" },
                },
                parents: [],
              },
            ] as T,
          };
        }
        if (url.endsWith(`/commits/${sha}`)) {
          return {
            data: {
              sha,
              stats: { additions: 1200, deletions: 10, total: 1210 },
              files: [{}, {}, {}],
            } as T,
          };
        }
        return {
          data: {
            private: false,
            default_branch: "main",
            fork: true,
            created_at: "2026-12-01T00:00:00Z",
            pushed_at: "2026-12-18T00:00:00Z",
            html_url: "https://github.com/octocat/forked-app",
            owner: { login: "octocat", id: 42 },
            parent: { full_name: "upstream/app", default_branch: "main" },
          } as T,
        };
      },
    };

    const detail = await fetchGitHubRepoDetail("octocat", "forked-app", mockHttp);
    expect(detail.isFork).toBe(true);
    expect(detail.parentFullName).toBe("upstream/app");
    expect(detail.createdAt).toBe("2026-12-01T00:00:00Z");

    const commits = await fetchGitHubRepoCommits("octocat", "forked-app", sha, 30, mockHttp);
    expect(commits).toHaveLength(1);
    expect(commits[0]?.authorLogin).toBe("octocat");

    const commitDetail = await fetchGitHubCommitDetail("octocat", "forked-app", sha, mockHttp);
    expect(commitDetail).toEqual({
      sha,
      additions: 1200,
      deletions: 10,
      totalChanges: 1210,
      filesChanged: 3,
    });

    const compare = await fetchGitHubCompare("octocat", "forked-app", "upstream:main", "octocat:main", mockHttp);
    expect(compare?.aheadBy).toBe(0);
    expect(compare?.behindBy).toBe(3);
  });
});
