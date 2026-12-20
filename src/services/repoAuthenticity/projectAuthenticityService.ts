import { randomUUID } from "crypto";
import { Prisma } from "../../generated/prisma/client";
import { prisma, type DatabaseClient } from "../../lib/prisma";
import {
  fetchGitHubCommitDetail,
  fetchGitHubCompare,
  fetchGitHubRawFile,
  fetchGitHubRepoCommits,
  fetchGitHubRepoContributors,
  fetchGitHubRepoDetail,
  fetchGitHubRepoTree,
  GitHubFetchError,
  type GitHubCommitDetail,
  type GitHubCommitSummary,
  type GitHubHttpClient,
} from "../githubRepoService";
import {
  AuthenticityReportSchema,
  type AuthenticityFlag,
  type AuthenticityReport,
  type AuthenticityRiskLevelValue,
  type ExternalCommitAuthor,
} from "./authenticitySchemas";
import { scanIdentityArtifacts } from "./identityArtifactScanner";

const inputJson = (value: unknown) => value as Prisma.InputJsonValue;

const MAX_INSPECTED_COMMITS = 100;
const MAX_COMMIT_STATS_WHEN_LARGE = 5;
const BURST_WINDOW_MS = 10 * 60 * 1000;
const PROCESSING_STALE_MS = 15 * 60 * 1000;

export class NonRetryableAuthenticityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NonRetryableAuthenticityError";
  }
}

export const enqueueProjectAuthenticityCheck = async (
  db: DatabaseClient,
  input: { submissionId: string; projectId: string; commitSha: string },
) =>
  db.outboxJob.create({
    data: {
      type: "PROJECT_AUTHENTICITY_CHECK",
      payload: {
        submissionId: input.submissionId,
        projectId: input.projectId,
        commitSha: input.commitSha,
      },
      dedupeKey: `project-authenticity:${input.submissionId}:${randomUUID()}`,
      maxAttempts: 4,
    },
    select: { id: true },
  });

const selectArtifactPaths = (treePaths: string[]): string[] => {
  const candidates: Array<{ path: string; priority: number }> = [];
  for (const rawPath of treePaths) {
    const lower = rawPath.toLowerCase();
    if (lower.includes("node_modules/")) continue;
    const base = lower.split("/").pop() ?? lower;
    if (lower === "package.json") {
      candidates.push({ path: rawPath, priority: 100 });
    } else if (/^(backend|server|frontend|client)\/package\.json$/i.test(lower)) {
      candidates.push({ path: rawPath, priority: 90 });
    } else if (lower === "license" || lower === "license.md" || lower === "license.txt") {
      candidates.push({ path: rawPath, priority: 85 });
    } else if (lower === "readme.md" || lower === "readme") {
      candidates.push({ path: rawPath, priority: 80 });
    } else if (base === "package.json" && lower.split("/").length <= 3) {
      candidates.push({ path: rawPath, priority: 60 });
    }
  }
  return candidates
    .sort((a, b) => b.priority - a.priority)
    .slice(0, 6)
    .map((item) => item.path);
};

export const isCommitByExpectedOwner = (
  commit: GitHubCommitSummary,
  expectedLoginLower: string,
  verifiedEmailsLower: Set<string>,
): boolean => {
  // Author login is authoritative when GitHub resolves the commit author account;
  // do not let committerLogin/committerEmail (e.g. from rebase/merge UI) mask another author.
  if (commit.authorLogin) {
    return commit.authorLogin.toLowerCase() === expectedLoginLower;
  }
  if (commit.authorEmail && verifiedEmailsLower.has(commit.authorEmail.trim().toLowerCase())) {
    return true;
  }
  return false;
};

const computeMaxBurstCluster = (timestampsMs: number[]): number => {
  if (timestampsMs.length === 0) return 0;
  const sorted = [...timestampsMs].sort((a, b) => a - b);
  let left = 0;
  let maxCluster = 1;
  for (let right = 0; right < sorted.length; right += 1) {
    while (sorted[right]! - sorted[left]! > BURST_WINDOW_MS) {
      left += 1;
    }
    maxCluster = Math.max(maxCluster, right - left + 1);
  }
  return maxCluster;
};

const selectCommitShasForStats = (commits: GitHubCommitSummary[]): string[] => {
  if (commits.length <= 10) {
    return commits.map((c) => c.sha);
  }

  const chosen = new Set<string>();
  const add = (sha?: string) => {
    if (sha && chosen.size < MAX_COMMIT_STATS_WHEN_LARGE) {
      chosen.add(sha);
    }
  };

  // Root / initial commits (parentCount === 0), oldest in window, and latest commit
  for (const commit of commits) {
    if (commit.parentCount === 0) add(commit.sha);
  }
  add(commits[commits.length - 1]?.sha);
  add(commits[0]?.sha);

  for (const commit of commits) {
    if (/initial|first commit|upload|add files|init\b|boilerplate|import/i.test(commit.message)) {
      add(commit.sha);
    }
  }

  const step = Math.max(1, Math.floor(commits.length / MAX_COMMIT_STATS_WHEN_LARGE));
  for (let i = 0; i < commits.length && chosen.size < MAX_COMMIT_STATS_WHEN_LARGE; i += step) {
    add(commits[i]?.sha);
  }

  return [...chosen];
};

const buildExternalAuthors = (
  commits: GitHubCommitSummary[],
  expectedLoginLower: string,
  verifiedEmailsLower: Set<string>,
): { ownerCommitCount: number; externalAuthors: ExternalCommitAuthor[] } => {
  let ownerCommitCount = 0;
  const externalMap = new Map<string, ExternalCommitAuthor>();

  for (const commit of commits) {
    if (isCommitByExpectedOwner(commit, expectedLoginLower, verifiedEmailsLower)) {
      ownerCommitCount += 1;
      continue;
    }
    const login = commit.authorLogin ?? null;
    const email = commit.authorEmail ?? null;
    const name = commit.authorName ?? null;
    const key = `${(login ?? "").toLowerCase()}|${(email ?? "").toLowerCase()}|${(name ?? "").toLowerCase()}`;
    const existing = externalMap.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      externalMap.set(key, { login, email, name, count: 1 });
    }
  }

  const externalAuthors = [...externalMap.values()].sort((a, b) => b.count - a.count).slice(0, 10);
  return { ownerCommitCount, externalAuthors };
};

export interface AuthenticityProcessorDeps {
  db?: typeof prisma;
  httpClient?: GitHubHttpClient;
}

export const processProjectAuthenticityCheck = async (
  payload: Record<string, unknown>,
  deps: AuthenticityProcessorDeps = {},
) => {
  const db = deps.db ?? prisma;
  const submissionId = typeof payload.submissionId === "string" ? payload.submissionId : "";
  if (!submissionId) return;

  const submission = await db.projectSubmission.findUnique({
    where: { id: submissionId },
    include: {
      user: {
        select: {
          id: true,
          githubId: true,
          githubLogin: true,
          githubVerifiedEmails: true,
          studentProfile: {
            select: { firstName: true, lastName: true },
          },
        },
      },
      progress: {
        select: {
          id: true,
          latestSubmissionId: true,
          unlockedAt: true,
          createdAt: true,
        },
      },
    },
  });
  if (!submission) return;

  if (submission.progress.latestSubmissionId !== submission.id || submission.status === "APPROVED") {
    return;
  }

  if (submission.repoVerificationStatus !== "VERIFIED" || !submission.commitSha) {
    await db.projectSubmission.updateMany({
      where: { id: submission.id, authenticityStatus: { in: ["QUEUED", "PROCESSING", "FAILED"] } },
      data: {
        authenticityStatus: "NOT_CHECKED",
        authenticityError: "Authenticity verification requires a verified repository snapshot with a valid commit SHA.",
      },
    });
    return;
  }

  const staleThreshold = new Date(Date.now() - PROCESSING_STALE_MS);
  const claimed = await db.projectSubmission.updateMany({
    where: {
      id: submission.id,
      OR: [
        { authenticityStatus: { in: ["QUEUED", "FAILED", "NOT_CHECKED"] } },
        { authenticityStatus: "PROCESSING", updatedAt: { lt: staleThreshold } },
      ],
    },
    data: {
      authenticityStatus: "PROCESSING",
      authenticityError: null,
    },
  });
  if (!claimed.count) return;

  const warnings: string[] = [];

  try {
    const repoDetail = await fetchGitHubRepoDetail(
      submission.repoOwner,
      submission.repoName,
      deps.httpClient,
    );

    const branchName = submission.branchName || repoDetail.defaultBranch || "main";
    const verifiedLogin = submission.submittedGitHubLogin ?? submission.user.githubLogin ?? null;
    const expectedLogin = verifiedLogin || submission.repoOwner;
    const expectedLoginLower = expectedLogin.toLowerCase();
    const verifiedEmailsLower = new Set(
      (submission.user.githubVerifiedEmails ?? []).map((email) => email.trim().toLowerCase()),
    );

    // 1. Fork comparison
    let aheadBy: number | null = null;
    let behindBy: number | null = null;
    if (repoDetail.isFork && repoDetail.parentFullName) {
      const [parentOwner] = repoDetail.parentFullName.split("/");
      const parentBranch = repoDetail.parentDefaultBranch || branchName;
      if (parentOwner) {
        const compare = await fetchGitHubCompare(
          submission.repoOwner,
          submission.repoName,
          `${parentOwner}:${parentBranch}`,
          `${submission.repoOwner}:${branchName}`,
          deps.httpClient,
        );
        if (compare) {
          aheadBy = compare.aheadBy;
          behindBy = compare.behindBy;
        } else {
          warnings.push("Could not compare fork against upstream parent repository.");
        }
      }
    }
    const untouchedFork = repoDetail.isFork && aheadBy !== null && aheadBy === 0;

    // 2. Bounded commit history (up to 100 commits) & selective commit stats
    const commits = await fetchGitHubRepoCommits(
      submission.repoOwner,
      submission.repoName,
      submission.commitSha,
      MAX_INSPECTED_COMMITS,
      deps.httpClient,
    );
    const totalInspected = commits.length;
    const cappedAt30 = totalInspected >= 30;
    if (totalInspected >= MAX_INSPECTED_COMMITS) {
      warnings.push(`Inspected the most recent ${MAX_INSPECTED_COMMITS} commits on the branch.`);
    }

    const { ownerCommitCount, externalAuthors } = buildExternalAuthors(
      commits,
      expectedLoginLower,
      verifiedEmailsLower,
    );
    const ownerCommitRatio = totalInspected > 0 ? Number((ownerCommitCount / totalInspected).toFixed(3)) : 0;

    // Check repository-wide contributors when commit window hits 30+ commits
    let externalContributorRatio: number | null = null;
    if (totalInspected >= 30) {
      const contributors = await fetchGitHubRepoContributors(
        submission.repoOwner,
        submission.repoName,
        deps.httpClient,
      );
      if (contributors && contributors.length > 0) {
        const totalContribs = contributors.reduce((sum, c) => sum + c.contributions, 0);
        const ownerContribs = contributors
          .filter((c) => c.login.toLowerCase() === expectedLoginLower)
          .reduce((sum, c) => sum + c.contributions, 0);
        if (totalContribs > 0) {
          externalContributorRatio = Number(((totalContribs - ownerContribs) / totalContribs).toFixed(3));
        }
      }
    }

    const commitTimestamps = commits
      .map((c) => (c.authorDate ? Date.parse(c.authorDate) : Number.NaN))
      .filter((ms) => Number.isFinite(ms));
    const minCommitMs = commitTimestamps.length > 0 ? Math.min(...commitTimestamps) : null;
    const maxCommitMs = commitTimestamps.length > 0 ? Math.max(...commitTimestamps) : null;
    const commitSpanHours =
      minCommitMs !== null && maxCommitMs !== null
        ? Number(((maxCommitMs - minCommitMs) / (1000 * 60 * 60)).toFixed(2))
        : null;
    const maxBurstClusterCount = computeMaxBurstCluster(commitTimestamps);

    const shasToInspect = selectCommitShasForStats(commits);
    const statDetails: GitHubCommitDetail[] = [];
    for (const sha of shasToInspect) {
      const detail = await fetchGitHubCommitDetail(
        submission.repoOwner,
        submission.repoName,
        sha,
        deps.httpClient,
      );
      if (detail) statDetails.push(detail);
    }

    let largestCommit: GitHubCommitDetail | null = null;
    for (const detail of statDetails) {
      if (!largestCommit || detail.additions > largestCommit.additions) {
        largestCommit = detail;
      }
    }

    const largestCommitAdditions = largestCommit?.additions ?? null;
    const largestCommitFiles = largestCommit?.filesChanged ?? null;

    const suspiciousZipDump = Boolean(
      (totalInspected <= 2 && largestCommitAdditions !== null && largestCommitAdditions >= 800)
      || (largestCommitFiles !== null && largestCommitFiles >= 35 && (largestCommitAdditions ?? 0) >= 1500 && totalInspected <= 4)
      || (totalInspected >= 3 && commitSpanHours !== null && commitSpanHours <= 0.25 && (largestCommitAdditions ?? 0) >= 1000),
    );

    // 3. Repo creation vs project unlock timeline
    const projectUnlockDate = submission.progress.unlockedAt ?? submission.progress.createdAt;
    const repoCreatedMs = repoDetail.createdAt ? Date.parse(repoDetail.createdAt) : Number.NaN;
    const unlockMs = projectUnlockDate.getTime();
    const submittedMs = submission.submittedAt.getTime();

    const hoursBetweenUnlockAndRepoCreate = Number.isFinite(repoCreatedMs)
      ? Number(((repoCreatedMs - unlockMs) / (1000 * 60 * 60)).toFixed(2))
      : null;
    const createdBeforeUnlockDays =
      hoursBetweenUnlockAndRepoCreate !== null && hoursBetweenUnlockAndRepoCreate < -24
        ? Number((Math.abs(hoursBetweenUnlockAndRepoCreate) / 24).toFixed(1))
        : null;
    const minutesBetweenCreateAndSubmit = Number.isFinite(repoCreatedMs)
      ? (submittedMs - repoCreatedMs) / (1000 * 60)
      : null;
    const rapidDumpMinutesAfterCreate =
      minutesBetweenCreateAndSubmit !== null
      && minutesBetweenCreateAndSubmit >= 0
      && minutesBetweenCreateAndSubmit <= 20
      && (largestCommitAdditions ?? 0) >= 1000
        ? Number(minutesBetweenCreateAndSubmit.toFixed(1))
        : null;

    // 4. Leftover identity artifacts in package.json, LICENSE, README.md
    let artifactScan = { checkedFiles: [] as string[], suspiciousMatches: [] as ReturnType<typeof scanIdentityArtifacts>["suspiciousMatches"] };
    try {
      const tree = await fetchGitHubRepoTree(
        submission.repoOwner,
        submission.repoName,
        submission.commitSha,
        deps.httpClient,
      );
      const artifactPaths = selectArtifactPaths(tree.entries.map((entry) => entry.path));
      const fetchedArtifacts = await Promise.all(
        artifactPaths.map((filePath) =>
          fetchGitHubRawFile(
            submission.repoOwner,
            submission.repoName,
            submission.commitSha!,
            filePath,
            16_000,
            deps.httpClient,
          ),
        ),
      );
      const readableArtifacts = fetchedArtifacts
        .filter((f): f is typeof f & { content: string } => typeof f.content === "string")
        .map((f) => ({ path: f.path, content: f.content }));

      const studentFullName = [
        submission.user.studentProfile?.firstName,
        submission.user.studentProfile?.lastName,
      ]
        .filter(Boolean)
        .join(" ")
        .trim() || null;

      artifactScan = scanIdentityArtifacts(readableArtifacts, {
        expectedGitHubLogin: expectedLogin,
        verifiedEmails: submission.user.githubVerifiedEmails ?? [],
        studentFullName,
      });
    } catch (treeErr) {
      warnings.push(
        treeErr instanceof Error ? `Skipped identity artifact scan: ${treeErr.message}` : "Skipped identity artifact scan.",
      );
    }

    // 5. Compute flags and heuristic risk score (0-100)
    const flags: AuthenticityFlag[] = [];
    let riskScore = 0;

    const ownerIdMismatch = Boolean(
      submission.user.githubId
      && repoDetail.ownerId
      && repoDetail.ownerId !== submission.user.githubId,
    );
    const ownerMatchesVerifiedUser = Boolean(
      verifiedLogin
      && submission.repoOwner.toLowerCase() === verifiedLogin.toLowerCase()
      && !ownerIdMismatch,
    );

    if (verifiedLogin && !ownerMatchesVerifiedUser) {
      riskScore += 40;
      flags.push({
        code: "OWNER_MISMATCH",
        severity: "HIGH",
        title: "Repository owner mismatch",
        detail: ownerIdMismatch
          ? `Repository owner ID (${repoDetail.ownerId}) does not match verified GitHub user @${verifiedLogin}.`
          : `Repository owner @${submission.repoOwner} does not match @${verifiedLogin}.`,
      });
    } else if (!verifiedLogin) {
      flags.push({
        code: "UNVERIFIED_GITHUB_ACCOUNT",
        severity: "INFO",
        title: "GitHub OAuth account not linked",
        detail: "Student submitted without a linked GitHub OAuth account; ownership could not be cryptographically verified.",
      });
    }

    if (untouchedFork) {
      riskScore += 45;
      flags.push({
        code: "UNTOUCHED_FORK",
        severity: "HIGH",
        title: "Untouched fork",
        detail: `Forked from ${repoDetail.parentFullName ?? "upstream"} with 0 commits ahead of upstream.`,
      });
    } else if (repoDetail.isFork) {
      riskScore += 15;
      flags.push({
        code: "FORKED_REPOSITORY",
        severity: "WARN",
        title: "Submitted repository is a fork",
        detail: `Forked from ${repoDetail.parentFullName ?? "upstream"}${aheadBy !== null ? ` (${aheadBy} commit(s) ahead, ${behindBy ?? 0} behind)` : ""}.`,
      });
    }

    if (totalInspected > 0 && ownerCommitRatio < 0.5) {
      riskScore += 35;
      flags.push({
        code: "LOW_OWNER_COMMIT_RATIO",
        severity: "HIGH",
        title: "Majority of commits authored by other accounts",
        detail: `Only ${ownerCommitCount}/${totalInspected} inspected commits (${Math.round(ownerCommitRatio * 100)}%) match @${expectedLogin}.`,
      });
    } else if (totalInspected > 0 && ownerCommitRatio < 0.85) {
      riskScore += 15;
      flags.push({
        code: "MIXED_COMMIT_AUTHORS",
        severity: "WARN",
        title: "External commit authors detected",
        detail: `${ownerCommitCount}/${totalInspected} inspected commits (${Math.round(ownerCommitRatio * 100)}%) match @${expectedLogin}.`,
      });
    } else if (externalContributorRatio !== null && externalContributorRatio > 0.35) {
      riskScore += 25;
      flags.push({
        code: "EXTERNAL_REPO_CONTRIBUTORS",
        severity: "WARN",
        title: "Significant external contributor history",
        detail: `${Math.round(externalContributorRatio * 100)}% of total repository contributions belong to other GitHub accounts beyond recent commits.`,
      });
    }

    if (suspiciousZipDump) {
      const highDump = totalInspected <= 2 && (largestCommitAdditions ?? 0) >= 2000;
      riskScore += highDump ? 35 : 25;
      flags.push({
        code: "SUSPICIOUS_ZIP_DUMP",
        severity: highDump ? "HIGH" : "WARN",
        title: "Bulk / single-dump commit pattern",
        detail: `${totalInspected} inspected commit(s); largest inspected commit added ${largestCommitAdditions ?? 0} lines across ${largestCommitFiles ?? 0} file(s)${commitSpanHours !== null ? ` (commit span ${commitSpanHours}h)` : ""}.`,
      });
    }

    if (createdBeforeUnlockDays !== null && createdBeforeUnlockDays >= 30) {
      riskScore += 20;
      flags.push({
        code: "REPO_CREATED_BEFORE_UNLOCK",
        severity: "WARN",
        title: "Repository pre-dates project unlock",
        detail: `Repository was created ${createdBeforeUnlockDays} days before this project was unlocked on DevGrid.`,
      });
    }

    if (rapidDumpMinutesAfterCreate !== null) {
      riskScore += 20;
      flags.push({
        code: "RAPID_CREATE_AND_SUBMIT",
        severity: "WARN",
        title: "Rapid repo creation and bulk push",
        detail: `Repository was created ${rapidDumpMinutesAfterCreate} minutes before submission with ${largestCommitAdditions ?? 0}+ lines in one commit.`,
      });
    }

    if (artifactScan.suspiciousMatches.length > 0) {
      riskScore += Math.min(30, artifactScan.suspiciousMatches.length * 15);
      flags.push({
        code: "LEFTOVER_IDENTITY_ARTIFACTS",
        severity: artifactScan.suspiciousMatches.length >= 2 ? "HIGH" : "WARN",
        title: "Leftover third-party attribution in repository files",
        detail: `Found ${artifactScan.suspiciousMatches.length} mismatched attribution reference(s) across ${[...new Set(artifactScan.suspiciousMatches.map((m) => m.file))].join(", ")}.`,
      });
    }

    riskScore = Math.min(100, riskScore);
    const riskLevel: AuthenticityRiskLevelValue =
      riskScore >= 50 ? "HIGH" : riskScore >= 20 ? "MEDIUM" : "LOW";

    const checkedAt = new Date().toISOString();
    const report: AuthenticityReport = AuthenticityReportSchema.parse({
      version: "repo-authenticity-v1",
      riskLevel,
      riskScore,
      flags,
      signals: {
        ownership: {
          verifiedGitHubLogin: verifiedLogin,
          repoOwner: submission.repoOwner,
          ownerMatchesVerifiedUser,
        },
        fork: {
          isFork: repoDetail.isFork,
          parentFullName: repoDetail.parentFullName,
          aheadBy,
          behindBy,
          untouchedFork,
        },
        commits: {
          totalInspected,
          cappedAt30,
          ownerCommitCount,
          ownerCommitRatio,
          externalAuthors,
          firstCommitAt: minCommitMs !== null ? new Date(minCommitMs).toISOString() : null,
          lastCommitAt: maxCommitMs !== null ? new Date(maxCommitMs).toISOString() : null,
          commitSpanHours,
          maxBurstClusterCount,
          inspectedCommitStatsCount: statDetails.length,
          largestCommitSha: largestCommit?.sha ?? null,
          largestCommitAdditions,
          largestCommitFiles,
          suspiciousZipDump,
        },
        timeline: {
          projectUnlockedAt: projectUnlockDate.toISOString(),
          repoCreatedAt: repoDetail.createdAt,
          hoursBetweenUnlockAndRepoCreate,
          createdBeforeUnlockDays,
          rapidDumpMinutesAfterCreate,
        },
        identityArtifacts: artifactScan,
      },
      warnings,
      checkedAt,
    });

    const latest = await db.projectSubmission.findUnique({
      where: { id: submission.id },
      select: { progress: { select: { latestSubmissionId: true } } },
    });
    if (!latest || latest.progress.latestSubmissionId !== submission.id) return;

    await db.projectSubmission.update({
      where: { id: submission.id },
      data: {
        authenticityStatus: "COMPLETED",
        authenticityRiskLevel: report.riskLevel,
        authenticityReportJson: inputJson(report),
        authenticityError: null,
        authenticityCheckedAt: new Date(checkedAt),
      },
    });
  } catch (error: unknown) {
    if (error instanceof GitHubFetchError && error.retryable) {
      await db.projectSubmission.updateMany({
        where: { id: submission.id, authenticityStatus: "PROCESSING" },
        data: {
          authenticityStatus: "QUEUED",
          authenticityError: error.message.slice(0, 1000),
        },
      });
      throw error;
    }

    const message = error instanceof Error ? error.message : "Unknown repo authenticity verification failure";
    await db.projectSubmission.updateMany({
      where: { id: submission.id, authenticityStatus: "PROCESSING" },
      data: {
        authenticityStatus: "FAILED",
        authenticityError: message.slice(0, 2000),
      },
    });
    throw new NonRetryableAuthenticityError(message);
  }
};
