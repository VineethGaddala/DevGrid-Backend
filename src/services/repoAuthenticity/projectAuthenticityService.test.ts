import { describe, expect, it, vi } from "vitest";
import type { GitHubHttpClient } from "../githubRepoService";
import type { AuthenticityReport } from "./authenticitySchemas";
import { processProjectAuthenticityCheck } from "./projectAuthenticityService";

const SHA = "a".repeat(40);

const createMockDb = (overrides?: Partial<{
  repoOwner: string;
  submittedGitHubLogin: string | null;
  githubLogin: string | null;
  githubVerifiedEmails: string[];
  unlockedAt: Date;
  submittedAt: Date;
}>) => {
  let persistedUpdate: Record<string, unknown> | null = null;

  const db = {
    projectSubmission: {
      findUnique: vi
        .fn()
        .mockResolvedValueOnce({
          id: "sub-1",
          projectId: "proj-1",
          repoOwner: overrides?.repoOwner ?? "alice-dev",
          repoName: "ecommerce-app",
          branchName: "main",
          commitSha: SHA,
          repoVerificationStatus: "VERIFIED",
          submittedGitHubLogin: overrides?.submittedGitHubLogin ?? "alice-dev",
          status: "SUBMITTED",
          submittedAt: overrides?.submittedAt ?? new Date("2026-12-18T10:00:00Z"),
          user: {
            id: "user-1",
            githubId: "101",
            githubLogin: overrides?.githubLogin ?? "alice-dev",
            githubVerifiedEmails: overrides?.githubVerifiedEmails ?? ["alice@college.edu"],
            studentProfile: { firstName: "Alice", lastName: "Smith" },
          },
          progress: {
            id: "prog-1",
            latestSubmissionId: "sub-1",
            unlockedAt: overrides?.unlockedAt ?? new Date("2026-12-10T10:00:00Z"),
            createdAt: new Date("2026-12-01T10:00:00Z"),
          },
        })
        .mockResolvedValueOnce({
          progress: { latestSubmissionId: "sub-1" },
        }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      update: vi.fn().mockImplementation(async (args: { data: Record<string, unknown> }) => {
        persistedUpdate = args.data;
        return { id: "sub-1", ...args.data };
      }),
    },
  };

  return {
    db: db as unknown as Parameters<typeof processProjectAuthenticityCheck>[1] extends infer D
      ? D extends { db?: infer DB }
        ? DB
        : never
      : never,
    getPersisted: () => persistedUpdate,
  };
};

describe("projectAuthenticityService", () => {
  it("marks incremental student-authored repositories created after unlock as LOW risk", async () => {
    const { db, getPersisted } = createMockDb();
    const mockHttp: GitHubHttpClient = {
      get: async <T = unknown>(url: string): Promise<{ data: T }> => {
        if (url.includes("/commits?")) {
          return {
            data: [
              {
                sha: SHA,
                author: { login: "alice-dev" },
                committer: { login: "alice-dev" },
                commit: {
                  message: "Add tests and checkout validation",
                  author: { name: "Alice", email: "alice@college.edu", date: "2026-12-17T12:00:00Z" },
                },
                parents: [{}],
              },
              {
                sha: "b".repeat(40),
                author: null,
                committer: null,
                commit: {
                  message: "Implement cart routes",
                  author: { name: "Alice", email: "alice@college.edu", date: "2026-12-14T09:00:00Z" },
                },
                parents: [{}],
              },
              {
                sha: "c".repeat(40),
                author: { login: "alice-dev" },
                committer: { login: "alice-dev" },
                commit: {
                  message: "Scaffold backend",
                  author: { name: "Alice", email: "alice@college.edu", date: "2026-12-11T08:00:00Z" },
                },
                parents: [],
              },
            ] as T,
          };
        }
        if (url.includes("/commits/")) {
          return { data: { sha: SHA, stats: { additions: 180, deletions: 20, total: 200 }, files: [1, 2, 3] } as T };
        }
        if (url.includes("/git/trees/")) {
          return { data: { truncated: false, tree: [{ path: "package.json", type: "blob", size: 200 }] } as T };
        }
        if (url.includes("raw.githubusercontent.com")) {
          return { data: JSON.stringify({ name: "app", author: "Alice Smith" }) as T };
        }
        return {
          data: {
            private: false,
            default_branch: "main",
            fork: false,
            created_at: "2026-12-11T07:00:00Z",
            owner: { login: "alice-dev", id: 101 },
          } as T,
        };
      },
    };

    await processProjectAuthenticityCheck({ submissionId: "sub-1" }, { db, httpClient: mockHttp });

    const persisted = getPersisted();
    expect(persisted?.authenticityStatus).toBe("COMPLETED");
    expect(persisted?.authenticityRiskLevel).toBe("LOW");
    const report = persisted?.authenticityReportJson as AuthenticityReport;
    expect(report.signals.commits.ownerCommitRatio).toBe(1);
    expect(report.signals.commits.suspiciousZipDump).toBe(false);
    expect(report.flags).toEqual([]);
  });

  it("flags untouched forks, external commit authors, ZIP dumps, pre-unlock repos, and leftover artifacts as HIGH risk", async () => {
    const { db, getPersisted } = createMockDb({
      unlockedAt: new Date("2026-12-10T10:00:00Z"),
      submittedAt: new Date("2026-12-18T10:00:00Z"),
    });
    const mockHttp: GitHubHttpClient = {
      get: async <T = unknown>(url: string): Promise<{ data: T }> => {
        if (url.includes("/compare/")) {
          return { data: { status: "identical", ahead_by: 0, behind_by: 5, total_commits: 0 } as T };
        }
        if (url.includes("/commits?")) {
          return {
            data: [
              {
                sha: SHA,
                author: { login: "original-author" },
                committer: { login: "original-author" },
                commit: {
                  message: "Initial commit",
                  author: { name: "Orig", email: "orig@other.dev", date: "2024-05-01T10:00:00Z" },
                },
                parents: [],
              },
            ] as T,
          };
        }
        if (url.includes("/commits/")) {
          return {
            data: {
              sha: SHA,
              stats: { additions: 3200, deletions: 0, total: 3200 },
              files: Array.from({ length: 42 }, (_, i) => ({ filename: `f${i}.ts` })),
            } as T,
          };
        }
        if (url.includes("/git/trees/")) {
          return {
            data: {
              truncated: false,
              tree: [{ path: "package.json", type: "blob", size: 300 }],
            } as T,
          };
        }
        if (url.includes("raw.githubusercontent.com")) {
          return {
            data: JSON.stringify({
              name: "copied",
              author: "Original Author",
              repository: "https://github.com/original-author/source-repo",
            }) as T,
          };
        }
        return {
          data: {
            private: false,
            default_branch: "main",
            fork: true,
            created_at: "2024-05-01T09:00:00Z",
            owner: { login: "alice-dev", id: 101 },
            parent: { full_name: "original-author/source-repo", default_branch: "main" },
          } as T,
        };
      },
    };

    await processProjectAuthenticityCheck({ submissionId: "sub-1" }, { db, httpClient: mockHttp });

    const persisted = getPersisted();
    expect(persisted?.authenticityStatus).toBe("COMPLETED");
    expect(persisted?.authenticityRiskLevel).toBe("HIGH");
    const report = persisted?.authenticityReportJson as AuthenticityReport;
    const flagCodes = report.flags.map((f) => f.code);
    expect(flagCodes).toContain("UNTOUCHED_FORK");
    expect(flagCodes).toContain("LOW_OWNER_COMMIT_RATIO");
    expect(flagCodes).toContain("SUSPICIOUS_ZIP_DUMP");
    expect(flagCodes).toContain("REPO_CREATED_BEFORE_UNLOCK");
    expect(flagCodes).toContain("LEFTOVER_IDENTITY_ARTIFACTS");
  });

  it("bounds /commits/<sha> stat calls to at most 5 commits when more than 10 commits are returned", async () => {
    const { db, getPersisted } = createMockDb();
    let commitDetailCalls = 0;
    const commits = Array.from({ length: 20 }, (_, i) => ({
      sha: `${i.toString(16).padStart(2, "0")}${"a".repeat(38)}`,
      author: { login: "alice-dev" },
      committer: { login: "alice-dev" },
      commit: {
        message: i === 19 ? "Initial commit" : `Step ${i}`,
        author: { name: "Alice", email: "alice@college.edu", date: `2026-12-${String(18 - Math.floor(i / 3)).padStart(2, "0")}T10:00:00Z` },
      },
      parents: i === 19 ? [] : [{}],
    }));

    const mockHttp: GitHubHttpClient = {
      get: async <T = unknown>(url: string): Promise<{ data: T }> => {
        if (url.includes("/commits?")) return { data: commits as T };
        if (url.includes("/commits/")) {
          commitDetailCalls += 1;
          return { data: { sha: SHA, stats: { additions: 50, deletions: 5, total: 55 }, files: [1, 2] } as T };
        }
        if (url.includes("/git/trees/")) return { data: { truncated: false, tree: [] } as T };
        return {
          data: {
            private: false,
            default_branch: "main",
            fork: false,
            created_at: "2026-12-11T07:00:00Z",
            owner: { login: "alice-dev", id: 101 },
          } as T,
        };
      },
    };

    await processProjectAuthenticityCheck({ submissionId: "sub-1" }, { db, httpClient: mockHttp });

    expect(commitDetailCalls).toBeLessThanOrEqual(5);
    const report = getPersisted()?.authenticityReportJson as AuthenticityReport;
    expect(report.signals.commits.totalInspected).toBe(20);
    expect(report.signals.commits.inspectedCommitStatsCount).toBeLessThanOrEqual(5);
  });
});
