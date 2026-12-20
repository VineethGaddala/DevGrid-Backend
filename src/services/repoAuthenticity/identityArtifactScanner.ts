import type { IdentityArtifactMatch } from "./authenticitySchemas";

export interface ArtifactScanContext {
  expectedGitHubLogin: string;
  verifiedEmails: string[];
  studentFullName?: string | null;
}

const IGNORED_GITHUB_OWNERS = new Set([
  "features",
  "topics",
  "apps",
  "marketplace",
  "sponsors",
  "pricing",
  "about",
  "security",
  "orgs",
  "settings",
  "badges",
  "shields",
  "github",
  "octocat",
  "yourusername",
  "your-username",
  "username",
  "user",
  "owner",
  "example",
  "vercel",
  "vitejs",
  "facebook",
  "prisma",
]);

const normalizeToken = (value: string) => value.trim().toLowerCase();

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const containsWholeToken = (haystackLower: string, tokenLower: string): boolean => {
  if (!tokenLower) return false;
  const pattern = new RegExp(`(^|[^a-z0-9_-])${escapeRegex(tokenLower)}([^a-z0-9_-]|$)`, "i");
  return pattern.test(haystackLower);
};

const matchesStudentIdentity = (candidate: string, ctx: ArtifactScanContext): boolean => {
  const lower = normalizeToken(candidate);
  if (!lower) return true;
  if (containsWholeToken(lower, ctx.expectedGitHubLogin.toLowerCase())) return true;

  for (const email of ctx.verifiedEmails) {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) continue;
    if (lower.includes(cleanEmail)) return true;
    const localPart = cleanEmail.split("@")[0];
    if (localPart && localPart.length >= 5 && containsWholeToken(lower, localPart)) return true;
  }

  if (ctx.studentFullName) {
    const fullNormalized = ctx.studentFullName.trim().toLowerCase().replace(/\s+/g, " ");
    if (fullNormalized.length >= 4 && containsWholeToken(lower, fullNormalized)) return true;

    const parts = fullNormalized
      .split(/\s+/)
      .filter((part) => part.length >= 3);
    if (parts.length >= 2) {
      const matchedCount = parts.filter((part) => containsWholeToken(lower, part)).length;
      if (matchedCount >= 2) return true;
    }
  }
  return false;
};

const extractGitHubRepoOwner = (urlValue: string): string | null => {
  const match = /github\.com\/([a-zA-Z0-9._-]+)\/[a-zA-Z0-9._-]+/i.exec(urlValue);
  if (!match?.[1]) return null;
  const owner = match[1].toLowerCase();
  if (IGNORED_GITHUB_OWNERS.has(owner)) return null;
  return match[1];
};

const scanPackageJson = (
  filePath: string,
  content: string,
  ctx: ArtifactScanContext,
): IdentityArtifactMatch[] => {
  const matches: IdentityArtifactMatch[] = [];
  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(content) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return matches;
    parsed = raw as Record<string, unknown>;
  } catch {
    return matches;
  }

  const authorRaw = parsed.author;
  const authorText =
    typeof authorRaw === "string"
      ? authorRaw.trim()
      : authorRaw && typeof authorRaw === "object" && !Array.isArray(authorRaw)
        ? [
            typeof (authorRaw as Record<string, unknown>).name === "string"
              ? (authorRaw as Record<string, unknown>).name
              : "",
            typeof (authorRaw as Record<string, unknown>).email === "string"
              ? (authorRaw as Record<string, unknown>).email
              : "",
            typeof (authorRaw as Record<string, unknown>).url === "string"
              ? (authorRaw as Record<string, unknown>).url
              : "",
          ]
            .filter(Boolean)
            .join(" ")
            .trim()
        : "";

  if (authorText && !matchesStudentIdentity(authorText, ctx)) {
    matches.push({
      file: filePath,
      field: "author",
      foundValue: authorText.slice(0, 140),
      reason: `package.json author does not match @${ctx.expectedGitHubLogin} or student profile name/email.`,
    });
  }

  const urlFields: Array<[string, unknown]> = [
    ["repository", parsed.repository],
    ["homepage", parsed.homepage],
    ["bugs", parsed.bugs],
  ];

  for (const [field, rawVal] of urlFields) {
    const urlStr =
      typeof rawVal === "string"
        ? rawVal
        : rawVal && typeof rawVal === "object" && !Array.isArray(rawVal) && typeof (rawVal as Record<string, unknown>).url === "string"
          ? ((rawVal as Record<string, unknown>).url as string)
          : "";
    if (!urlStr) continue;
    const owner = extractGitHubRepoOwner(urlStr);
    if (owner && owner.toLowerCase() !== ctx.expectedGitHubLogin.toLowerCase()) {
      matches.push({
        file: filePath,
        field,
        foundValue: urlStr.slice(0, 160),
        reason: `Points to GitHub owner @${owner} instead of @${ctx.expectedGitHubLogin}.`,
      });
    }
  }

  return matches;
};

const scanLicenseFile = (
  filePath: string,
  content: string,
  ctx: ArtifactScanContext,
): IdentityArtifactMatch[] => {
  const matches: IdentityArtifactMatch[] = [];
  const copyrightPattern = /copyright\s*(?:\(c\)|©)?\s*(?:\d{4}(?:\s*-\s*\d{4})?)?\s+([^\r\n]+)/gi;
  let execResult: RegExpExecArray | null;
  let checked = 0;

  while ((execResult = copyrightPattern.exec(content)) !== null && checked < 3) {
    checked += 1;
    const holder = (execResult[1] ?? "").trim().replace(/[.,;]+$/, "");
    if (!holder || holder.length < 3) continue;
    if (/^(the\s+authors|all\s+rights\s+reserved|mit|isc|apache)/i.test(holder)) continue;
    if (!matchesStudentIdentity(holder, ctx)) {
      matches.push({
        file: filePath,
        field: "copyright",
        foundValue: holder.slice(0, 140),
        reason: `LICENSE copyright holder does not match @${ctx.expectedGitHubLogin} or student profile.`,
      });
    }
  }

  return matches;
};

const scanReadmeFile = (
  filePath: string,
  content: string,
  ctx: ArtifactScanContext,
): IdentityArtifactMatch[] => {
  const matches: IdentityArtifactMatch[] = [];
  const seenOwners = new Set<string>();
  const urlPattern = /https?:\/\/(?:www\.)?github\.com\/([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._-]+)/gi;
  let execResult: RegExpExecArray | null;

  while ((execResult = urlPattern.exec(content)) !== null) {
    const owner = execResult[1] ?? "";
    const repo = execResult[2] ?? "";
    const lowerOwner = owner.toLowerCase();
    if (!owner || IGNORED_GITHUB_OWNERS.has(lowerOwner)) continue;
    if (lowerOwner === ctx.expectedGitHubLogin.toLowerCase()) continue;
    if (seenOwners.has(lowerOwner)) continue;
    seenOwners.add(lowerOwner);
    matches.push({
      file: filePath,
      field: "github_link",
      foundValue: `https://github.com/${owner}/${repo}`.slice(0, 160),
      reason: `README references another GitHub owner (@${owner}) rather than @${ctx.expectedGitHubLogin}.`,
    });
    if (matches.length >= 3) break;
  }

  return matches;
};

export const scanIdentityArtifacts = (
  files: Array<{ path: string; content: string }>,
  ctx: ArtifactScanContext,
): { checkedFiles: string[]; suspiciousMatches: IdentityArtifactMatch[] } => {
  const checkedFiles: string[] = [];
  const suspiciousMatches: IdentityArtifactMatch[] = [];

  for (const file of files) {
    const lower = file.path.toLowerCase();
    const base = lower.split("/").pop() ?? lower;
    checkedFiles.push(file.path);

    if (base === "package.json") {
      suspiciousMatches.push(...scanPackageJson(file.path, file.content, ctx));
    } else if (base === "license" || base === "license.md" || base === "license.txt") {
      suspiciousMatches.push(...scanLicenseFile(file.path, file.content, ctx));
    } else if (base === "readme.md" || base === "readme") {
      suspiciousMatches.push(...scanReadmeFile(file.path, file.content, ctx));
    }
  }

  return { checkedFiles, suspiciousMatches };
};
