import { z } from "zod";

export const AuthenticityRiskLevelSchema = z.enum(["LOW", "MEDIUM", "HIGH"]);
export type AuthenticityRiskLevelValue = z.infer<typeof AuthenticityRiskLevelSchema>;

export const AuthenticityFlagSeveritySchema = z.enum(["INFO", "WARN", "HIGH"]);
export type AuthenticityFlagSeverity = z.infer<typeof AuthenticityFlagSeveritySchema>;

export const AuthenticityFlagSchema = z.object({
  code: z.string(),
  severity: AuthenticityFlagSeveritySchema,
  title: z.string(),
  detail: z.string(),
});
export type AuthenticityFlag = z.infer<typeof AuthenticityFlagSchema>;

export const ExternalCommitAuthorSchema = z.object({
  login: z.string().nullable(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  count: z.number().int().nonnegative(),
});
export type ExternalCommitAuthor = z.infer<typeof ExternalCommitAuthorSchema>;

export const IdentityArtifactMatchSchema = z.object({
  file: z.string(),
  field: z.string(),
  foundValue: z.string(),
  reason: z.string(),
});
export type IdentityArtifactMatch = z.infer<typeof IdentityArtifactMatchSchema>;

export const AuthenticityReportSchema = z.object({
  version: z.literal("repo-authenticity-v1"),
  riskLevel: AuthenticityRiskLevelSchema,
  riskScore: z.number().min(0).max(100),
  flags: z.array(AuthenticityFlagSchema),
  signals: z.object({
    ownership: z.object({
      verifiedGitHubLogin: z.string().nullable(),
      repoOwner: z.string(),
      ownerMatchesVerifiedUser: z.boolean(),
    }),
    fork: z.object({
      isFork: z.boolean(),
      parentFullName: z.string().nullable(),
      aheadBy: z.number().int().nullable(),
      behindBy: z.number().int().nullable(),
      untouchedFork: z.boolean(),
    }),
    commits: z.object({
      totalInspected: z.number().int().nonnegative(),
      cappedAt30: z.boolean(),
      ownerCommitCount: z.number().int().nonnegative(),
      ownerCommitRatio: z.number().min(0).max(1),
      externalAuthors: z.array(ExternalCommitAuthorSchema),
      firstCommitAt: z.string().nullable(),
      lastCommitAt: z.string().nullable(),
      commitSpanHours: z.number().nullable(),
      maxBurstClusterCount: z.number().int().nonnegative(),
      inspectedCommitStatsCount: z.number().int().nonnegative(),
      largestCommitSha: z.string().nullable(),
      largestCommitAdditions: z.number().int().nullable(),
      largestCommitFiles: z.number().int().nullable(),
      suspiciousZipDump: z.boolean(),
    }),
    timeline: z.object({
      projectUnlockedAt: z.string().nullable(),
      repoCreatedAt: z.string().nullable(),
      hoursBetweenUnlockAndRepoCreate: z.number().nullable(),
      createdBeforeUnlockDays: z.number().nullable(),
      rapidDumpMinutesAfterCreate: z.number().nullable(),
    }),
    identityArtifacts: z.object({
      checkedFiles: z.array(z.string()),
      suspiciousMatches: z.array(IdentityArtifactMatchSchema),
    }),
  }),
  warnings: z.array(z.string()),
  checkedAt: z.string(),
});

export type AuthenticityReport = z.infer<typeof AuthenticityReportSchema>;
