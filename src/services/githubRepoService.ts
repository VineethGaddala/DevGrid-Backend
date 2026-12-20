import axios, { isAxiosError } from "axios";

export class GitHubRepoValidationError extends Error {
  status: number;
  code: string;
  details: Record<string, unknown>;

  constructor(
    message: string,
    status = 422,
    code = "INVALID_GITHUB_REPOSITORY",
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "GitHubRepoValidationError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ParsedGitHubRepo {
  owner: string;
  repo: string;
  canonicalUrl: string;
}

export interface GitHubRepoSnapshot {
  canonicalUrl: string;
  owner: string;
  repo: string;
  branchName: string | null;
  commitSha: string | null;
  verificationStatus: "VERIFIED" | "UNVERIFIED_UNAVAILABLE";
  metadata: Record<string, unknown>;
}

export interface GitHubRepoDetail {
  ownerLogin: string;
  ownerId: string | null;
  defaultBranch: string;
  isPrivate: boolean;
  isFork: boolean;
  parentFullName: string | null;
  parentDefaultBranch: string | null;
  createdAt: string | null;
  pushedAt: string | null;
  htmlUrl: string;
}

export interface GitHubCommitSummary {
  sha: string;
  authorLogin: string | null;
  authorName: string | null;
  authorEmail: string | null;
  authorDate: string | null;
  committerLogin: string | null;
  committerEmail: string | null;
  committerDate: string | null;
  message: string;
  parentCount: number;
}

export interface GitHubCommitDetail {
  sha: string;
  additions: number;
  deletions: number;
  totalChanges: number;
  filesChanged: number;
}

export interface GitHubCompareResult {
  status: string | null;
  aheadBy: number;
  behindBy: number;
  totalCommits: number;
}

const OWNER_PATTERN = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;
const REPO_PATTERN = /^[a-zA-Z0-9._-]{1,100}$/;

export const parsePublicGitHubRepoUrl = (rawUrl: unknown): ParsedGitHubRepo => {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new GitHubRepoValidationError("A public GitHub repository URL is required.");
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new GitHubRepoValidationError("Enter a valid https://github.com/<owner>/<repo> URL.");
  }

  if (parsed.protocol !== "https:") {
    throw new GitHubRepoValidationError("Repository URL must use https://.");
  }
  if (parsed.username || parsed.password || parsed.port) {
    throw new GitHubRepoValidationError("Repository URL must not include credentials or custom ports.");
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname !== "github.com" && hostname !== "www.github.com") {
    throw new GitHubRepoValidationError("Only public https://github.com/<owner>/<repo> URLs are supported.");
  }
  if (parsed.search || parsed.hash) {
    throw new GitHubRepoValidationError("Repository URL must point to the repository root without query parameters or fragments.");
  }

  const segments = parsed.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  if (segments.length !== 2) {
    throw new GitHubRepoValidationError("Repository URL must follow https://github.com/<owner>/<repo>.");
  }

  const owner = segments[0]!;
  const rawRepo = segments[1]!.replace(/\.git$/i, "");
  if (!OWNER_PATTERN.test(owner)) {
    throw new GitHubRepoValidationError("Invalid GitHub repository owner name.");
  }
  if (!REPO_PATTERN.test(rawRepo) || rawRepo === "." || rawRepo === "..") {
    throw new GitHubRepoValidationError("Invalid GitHub repository name.");
  }

  return {
    owner,
    repo: rawRepo,
    canonicalUrl: `https://github.com/${owner}/${rawRepo}`,
  };
};

export interface GitHubHttpClient {
  get: <T = unknown>(
    url: string,
    config: {
      headers: Record<string, string>;
      timeout: number;
      maxRedirects: number;
      maxContentLength: number;
      responseType?: "text" | "json";
      transformResponse?: Array<(data: unknown) => unknown>;
    },
  ) => Promise<{ data: T }>;
}

export class GitHubFetchError extends Error {
  retryable: boolean;
  status?: number | undefined;
  retryAfterMs?: number | undefined;

  constructor(
    message: string,
    retryable: boolean,
    status?: number,
    retryAfterMs?: number,
  ) {
    super(message);
    this.name = "GitHubFetchError";
    this.retryable = retryable;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface RepoTreeEntry {
  path: string;
  size: number;
}

export interface GitHubRepoTreeResult {
  entries: RepoTreeEntry[];
  truncated: boolean;
}

export interface GitHubActionsRunSummary {
  name: string;
  status: string | null;
  conclusion: string | null;
  htmlUrl: string | null;
}

export interface GitHubActionsEvidenceResult {
  checked: boolean;
  totalRuns: number;
  hasSuccessfulRun: boolean;
  runs: GitHubActionsRunSummary[];
  warning?: string | undefined;
}

export interface FetchedGitHubFile {
  path: string;
  content: string | null;
  originalLength: number;
  truncated: boolean;
  skippedReason?: string | undefined;
}

const defaultHttpClient: GitHubHttpClient = axios;

const githubHeaders = () => {
  const token = process.env.GITHUB_TOKEN?.trim();
  return {
    Accept: "application/vnd.github+json",
    "User-Agent": "DevGrid-Project-Submission",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
};

export const verifyAndFetchGitHubRepoSnapshot = async (
  rawUrl: unknown,
  httpClient: GitHubHttpClient = defaultHttpClient,
): Promise<GitHubRepoSnapshot> => {
  const parsed = parsePublicGitHubRepoUrl(rawUrl);
  const repoEndpoint = `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`;
  const requestConfig = {
    headers: githubHeaders(),
    timeout: 5000,
    maxRedirects: 0,
    maxContentLength: 512 * 1024,
  };

  try {
    const repoResponse = await httpClient.get<{
      private?: boolean;
      default_branch?: string;
      html_url?: string;
      description?: string | null;
      language?: string | null;
      pushed_at?: string | null;
      created_at?: string | null;
      fork?: boolean;
      owner?: { login?: string; id?: number | string } | null;
      parent?: { full_name?: string; default_branch?: string } | null;
    }>(repoEndpoint, requestConfig);

    const repoData = repoResponse.data;
    if (!repoData || typeof repoData !== "object" || repoData.private === true) {
      throw new GitHubRepoValidationError(
        "Repository must be public on GitHub.",
        422,
        "REPOSITORY_NOT_PUBLIC",
      );
    }

    const defaultBranch = typeof repoData.default_branch === "string" && repoData.default_branch.trim()
      ? repoData.default_branch.trim()
      : "main";

    let commitSha: string | null = null;
    try {
      const commitEndpoint = `${repoEndpoint}/commits/${encodeURIComponent(defaultBranch)}`;
      const commitResponse = await httpClient.get<{ sha?: string }>(commitEndpoint, requestConfig);
      if (typeof commitResponse.data?.sha === "string" && /^[0-9a-f]{40}$/i.test(commitResponse.data.sha)) {
        commitSha = commitResponse.data.sha;
      }
    } catch {
      commitSha = null;
    }

    return {
      canonicalUrl: parsed.canonicalUrl,
      owner: parsed.owner,
      repo: parsed.repo,
      branchName: defaultBranch,
      commitSha,
      verificationStatus: "VERIFIED",
      metadata: {
        htmlUrl: typeof repoData.html_url === "string" ? repoData.html_url : parsed.canonicalUrl,
        description: repoData.description ?? null,
        language: repoData.language ?? null,
        pushedAt: repoData.pushed_at ?? null,
        createdAt: repoData.created_at ?? null,
        isFork: Boolean(repoData.fork),
        parentFullName: typeof repoData.parent?.full_name === "string" ? repoData.parent.full_name : null,
        parentDefaultBranch: typeof repoData.parent?.default_branch === "string" ? repoData.parent.default_branch : null,
        ownerLogin: typeof repoData.owner?.login === "string" ? repoData.owner.login : parsed.owner,
        ownerId: repoData.owner?.id !== undefined && repoData.owner?.id !== null ? String(repoData.owner.id) : null,
      },
    };
  } catch (error: unknown) {
    if (error instanceof GitHubRepoValidationError) throw error;

    const status = isAxiosError(error)
      ? error.response?.status
      : typeof error === "object" && error && "response" in error
        ? (error as { response?: { status?: number } }).response?.status
        : undefined;

    if (status === 404) {
      throw new GitHubRepoValidationError(
        "GitHub repository was not found or is private. Make sure the repository is public and spelled correctly.",
        422,
        "REPOSITORY_NOT_FOUND_OR_PRIVATE",
      );
    }

    if (process.env.GITHUB_VERIFY_STRICT === "true") {
      throw new GitHubRepoValidationError(
        "Could not verify the GitHub repository right now. Please try again shortly.",
        503,
        "GITHUB_VERIFICATION_UNAVAILABLE",
      );
    }

    return {
      canonicalUrl: parsed.canonicalUrl,
      owner: parsed.owner,
      repo: parsed.repo,
      branchName: null,
      commitSha: null,
      verificationStatus: "UNVERIFIED_UNAVAILABLE",
      metadata: {
        warning: status === 403 || status === 429
          ? "GitHub API rate limit reached; commit SHA will be captured when verified."
          : "GitHub API was unreachable during submission; repository URL format was validated.",
      },
    };
  }
};

const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/i;

const assertSafeRepoCoordinates = (owner: string, repo: string, commitSha: string) => {
  if (!OWNER_PATTERN.test(owner) || !REPO_PATTERN.test(repo) || repo === "." || repo === "..") {
    throw new GitHubFetchError("Invalid GitHub repository owner or name.", false, 422);
  }
  if (!COMMIT_SHA_PATTERN.test(commitSha)) {
    throw new GitHubFetchError("A valid 40-character Git commit SHA is required.", false, 422);
  }
};

const extractAxiosStatus = (error: unknown): { status?: number | undefined; retryAfterMs?: number | undefined } => {
  if (isAxiosError(error)) {
    const retryHeader = error.response?.headers?.["retry-after"];
    const retrySeconds = Number(retryHeader);
    return {
      status: error.response?.status,
      retryAfterMs: Number.isFinite(retrySeconds) && retrySeconds >= 0 ? retrySeconds * 1000 : undefined,
    };
  }
  if (typeof error === "object" && error && "response" in error) {
    return {
      status: (error as { response?: { status?: number } }).response?.status,
    };
  }
  return {};
};

export const fetchGitHubRepoTree = async (
  owner: string,
  repo: string,
  commitSha: string,
  httpClient: GitHubHttpClient = defaultHttpClient,
): Promise<GitHubRepoTreeResult> => {
  assertSafeRepoCoordinates(owner, repo, commitSha);
  const treeEndpoint = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${commitSha}?recursive=1`;

  try {
    const response = await httpClient.get<{
      truncated?: boolean;
      tree?: Array<{ path?: string; type?: string; size?: number }>;
    }>(treeEndpoint, {
      headers: githubHeaders(),
      timeout: 10_000,
      maxRedirects: 0,
      maxContentLength: 2 * 1024 * 1024,
    });

    const rawTree = Array.isArray(response.data?.tree) ? response.data.tree : [];
    const entries: RepoTreeEntry[] = [];
    for (const item of rawTree) {
      if (item.type !== "blob" || typeof item.path !== "string" || !item.path.trim()) continue;
      entries.push({
        path: item.path,
        size: typeof item.size === "number" && Number.isFinite(item.size) ? item.size : 0,
      });
    }

    return {
      entries,
      truncated: Boolean(response.data?.truncated),
    };
  } catch (error: unknown) {
    if (error instanceof GitHubFetchError) throw error;
    const { status, retryAfterMs } = extractAxiosStatus(error);
    if (status === 409) {
      return { entries: [], truncated: false };
    }
    if (status === 404) {
      throw new GitHubFetchError(
        "Submitted repository or commit SHA was not found on GitHub (it may be private or force-pushed).",
        false,
        404,
      );
    }
    const retryable = !status || status === 403 || status === 408 || status === 429 || status >= 500;
    throw new GitHubFetchError(
      `Failed to fetch repository file tree from GitHub${status ? ` (HTTP ${status})` : ""}.`,
      retryable,
      status,
      retryAfterMs,
    );
  }
};

export const fetchGitHubActionsEvidence = async (
  owner: string,
  repo: string,
  commitSha: string,
  httpClient: GitHubHttpClient = defaultHttpClient,
): Promise<GitHubActionsEvidenceResult> => {
  assertSafeRepoCoordinates(owner, repo, commitSha);
  const runsEndpoint = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?head_sha=${commitSha}&per_page=10`;

  try {
    const response = await httpClient.get<{
      total_count?: number;
      workflow_runs?: Array<{
        name?: string;
        status?: string | null;
        conclusion?: string | null;
        html_url?: string | null;
      }>;
    }>(runsEndpoint, {
      headers: githubHeaders(),
      timeout: 6_000,
      maxRedirects: 0,
      maxContentLength: 512 * 1024,
    });

    const runs: GitHubActionsRunSummary[] = Array.isArray(response.data?.workflow_runs)
      ? response.data.workflow_runs.slice(0, 10).map((run) => ({
          name: typeof run.name === "string" && run.name.trim() ? run.name : "Workflow",
          status: run.status ?? null,
          conclusion: run.conclusion ?? null,
          htmlUrl: typeof run.html_url === "string" ? run.html_url : null,
        }))
      : [];

    const totalRuns = typeof response.data?.total_count === "number" ? response.data.total_count : runs.length;
    const hasSuccessfulRun = runs.some((run) => run.conclusion === "success");

    return {
      checked: true,
      totalRuns,
      hasSuccessfulRun,
      runs,
    };
  } catch (error: unknown) {
    const { status } = extractAxiosStatus(error);
    return {
      checked: false,
      totalRuns: 0,
      hasSuccessfulRun: false,
      runs: [],
      warning: `Could not query GitHub Actions runs${status ? ` (HTTP ${status})` : ""}.`,
    };
  }
};

export const fetchGitHubRawFile = async (
  owner: string,
  repo: string,
  commitSha: string,
  filePath: string,
  maxChars = 12_000,
  httpClient: GitHubHttpClient = defaultHttpClient,
): Promise<FetchedGitHubFile> => {
  assertSafeRepoCoordinates(owner, repo, commitSha);
  const segments = filePath.split("/").filter(Boolean);
  if (!segments.length || segments.some((segment) => segment === "." || segment === "..")) {
    return {
      path: filePath,
      content: null,
      originalLength: 0,
      truncated: false,
      skippedReason: "invalid_path",
    };
  }

  const encodedPath = segments.map((segment) => encodeURIComponent(segment)).join("/");
  const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${commitSha}/${encodedPath}`;

  try {
    const response = await httpClient.get<unknown>(rawUrl, {
      headers: {
        "User-Agent": "DevGrid-Project-Submission",
      },
      timeout: 7_000,
      maxRedirects: 0,
      maxContentLength: 256 * 1024,
      responseType: "text",
      transformResponse: [(data) => data],
    });

    const rawText = typeof response.data === "string"
      ? response.data
      : response.data !== undefined && response.data !== null
        ? JSON.stringify(response.data, null, 2)
        : "";

    if (rawText.includes("\u0000")) {
      return {
        path: filePath,
        content: null,
        originalLength: rawText.length,
        truncated: false,
        skippedReason: "binary_file",
      };
    }

    const originalLength = rawText.length;
    if (originalLength > maxChars) {
      return {
        path: filePath,
        content: `${rawText.slice(0, maxChars)}\n\n[... truncated at ${maxChars} of ${originalLength} chars ...]`,
        originalLength,
        truncated: true,
      };
    }

    return {
      path: filePath,
      content: rawText,
      originalLength,
      truncated: false,
    };
  } catch (error: unknown) {
    const { status } = extractAxiosStatus(error);
    if (status === 404) {
      return {
        path: filePath,
        content: null,
        originalLength: 0,
        truncated: false,
        skippedReason: "not_found",
      };
    }
    return {
      path: filePath,
      content: null,
      originalLength: 0,
      truncated: false,
      skippedReason: status ? `http_${status}` : "fetch_failed",
    };
  }
};

const assertSafeOwnerRepo = (owner: string, repo: string) => {
  if (!OWNER_PATTERN.test(owner) || !REPO_PATTERN.test(repo) || repo === "." || repo === "..") {
    throw new GitHubFetchError("Invalid GitHub repository owner or name.", false, 422);
  }
};

export const fetchGitHubRepoDetail = async (
  owner: string,
  repo: string,
  httpClient: GitHubHttpClient = defaultHttpClient,
): Promise<GitHubRepoDetail> => {
  assertSafeOwnerRepo(owner, repo);
  const endpoint = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  try {
    const response = await httpClient.get<{
      private?: boolean;
      default_branch?: string;
      fork?: boolean;
      created_at?: string | null;
      pushed_at?: string | null;
      html_url?: string;
      owner?: { login?: string; id?: number | string } | null;
      parent?: { full_name?: string; default_branch?: string } | null;
    }>(endpoint, {
      headers: githubHeaders(),
      timeout: 6_000,
      maxRedirects: 0,
      maxContentLength: 512 * 1024,
    });

    const data = response.data;
    if (!data || typeof data !== "object" || data.private === true) {
      throw new GitHubFetchError("Repository is private or unavailable.", false, 422);
    }

    return {
      ownerLogin: typeof data.owner?.login === "string" && data.owner.login.trim() ? data.owner.login.trim() : owner,
      ownerId: data.owner?.id !== undefined && data.owner?.id !== null ? String(data.owner.id) : null,
      defaultBranch: typeof data.default_branch === "string" && data.default_branch.trim() ? data.default_branch.trim() : "main",
      isPrivate: Boolean(data.private),
      isFork: Boolean(data.fork),
      parentFullName: typeof data.parent?.full_name === "string" ? data.parent.full_name : null,
      parentDefaultBranch: typeof data.parent?.default_branch === "string" ? data.parent.default_branch : null,
      createdAt: typeof data.created_at === "string" ? data.created_at : null,
      pushedAt: typeof data.pushed_at === "string" ? data.pushed_at : null,
      htmlUrl: typeof data.html_url === "string" ? data.html_url : `https://github.com/${owner}/${repo}`,
    };
  } catch (error: unknown) {
    if (error instanceof GitHubFetchError) throw error;
    const { status, retryAfterMs } = extractAxiosStatus(error);
    if (status === 404) {
      throw new GitHubFetchError("Repository was not found or became private on GitHub.", false, 404);
    }
    const retryable = !status || status === 403 || status === 408 || status === 429 || status >= 500;
    throw new GitHubFetchError(
      `Failed to fetch GitHub repository metadata${status ? ` (HTTP ${status})` : ""}.`,
      retryable,
      status,
      retryAfterMs,
    );
  }
};

export const fetchGitHubRepoCommits = async (
  owner: string,
  repo: string,
  ref: string,
  perPage = 100,
  httpClient: GitHubHttpClient = defaultHttpClient,
): Promise<GitHubCommitSummary[]> => {
  assertSafeOwnerRepo(owner, repo);
  const clampedPerPage = Math.max(1, Math.min(100, Math.trunc(perPage)));
  const endpoint = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?sha=${encodeURIComponent(ref)}&per_page=${clampedPerPage}`;

  try {
    const response = await httpClient.get<
      Array<{
        sha?: string;
        author?: { login?: string } | null;
        committer?: { login?: string } | null;
        commit?: {
          message?: string;
          author?: { name?: string; email?: string; date?: string } | null;
          committer?: { name?: string; email?: string; date?: string } | null;
        } | null;
        parents?: Array<unknown>;
      }>
    >(endpoint, {
      headers: githubHeaders(),
      timeout: 8_000,
      maxRedirects: 0,
      maxContentLength: 1024 * 1024,
    });

    if (!Array.isArray(response.data)) return [];
    return response.data
      .filter((item): item is NonNullable<typeof item> & { sha: string } => typeof item?.sha === "string" && COMMIT_SHA_PATTERN.test(item.sha))
      .map((item) => ({
        sha: item.sha,
        authorLogin: typeof item.author?.login === "string" ? item.author.login : null,
        authorName: typeof item.commit?.author?.name === "string" ? item.commit.author.name : null,
        authorEmail: typeof item.commit?.author?.email === "string" ? item.commit.author.email : null,
        authorDate: typeof item.commit?.author?.date === "string" ? item.commit.author.date : null,
        committerLogin: typeof item.committer?.login === "string" ? item.committer.login : null,
        committerEmail: typeof item.commit?.committer?.email === "string" ? item.commit.committer.email : null,
        committerDate: typeof item.commit?.committer?.date === "string" ? item.commit.committer.date : null,
        message: typeof item.commit?.message === "string" ? item.commit.message : "",
        parentCount: Array.isArray(item.parents) ? item.parents.length : 0,
      }));
  } catch (error: unknown) {
    const { status, retryAfterMs } = extractAxiosStatus(error);
    if (status === 409) return [];
    if (status === 404) {
      throw new GitHubFetchError("Commit history not found on GitHub.", false, 404);
    }
    const retryable = !status || status === 403 || status === 408 || status === 429 || status >= 500;
    throw new GitHubFetchError(
      `Failed to fetch commit history from GitHub${status ? ` (HTTP ${status})` : ""}.`,
      retryable,
      status,
      retryAfterMs,
    );
  }
};

export const fetchGitHubCommitDetail = async (
  owner: string,
  repo: string,
  commitSha: string,
  httpClient: GitHubHttpClient = defaultHttpClient,
): Promise<GitHubCommitDetail | null> => {
  assertSafeRepoCoordinates(owner, repo, commitSha);
  const endpoint = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${commitSha}`;

  try {
    const response = await httpClient.get<{
      sha?: string;
      stats?: { additions?: number; deletions?: number; total?: number } | null;
      files?: Array<unknown>;
    }>(endpoint, {
      headers: githubHeaders(),
      timeout: 7_000,
      maxRedirects: 0,
      maxContentLength: 2 * 1024 * 1024,
    });

    const stats = response.data?.stats;
    const additions = typeof stats?.additions === "number" && Number.isFinite(stats.additions) ? stats.additions : 0;
    const deletions = typeof stats?.deletions === "number" && Number.isFinite(stats.deletions) ? stats.deletions : 0;
    const totalChanges = typeof stats?.total === "number" && Number.isFinite(stats.total) ? stats.total : additions + deletions;
    const filesChanged = Array.isArray(response.data?.files) ? response.data.files.length : 0;

    return {
      sha: typeof response.data?.sha === "string" ? response.data.sha : commitSha,
      additions,
      deletions,
      totalChanges,
      filesChanged,
    };
  } catch {
    return null;
  }
};

export interface GitHubContributorSummary {
  login: string;
  contributions: number;
}

export const fetchGitHubRepoContributors = async (
  owner: string,
  repo: string,
  httpClient: GitHubHttpClient = defaultHttpClient,
): Promise<GitHubContributorSummary[] | null> => {
  assertSafeOwnerRepo(owner, repo);
  const endpoint = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contributors?per_page=30`;
  try {
    const response = await httpClient.get<Array<{ login?: string; contributions?: number; type?: string }>>(endpoint, {
      headers: githubHeaders(),
      timeout: 6_000,
      maxRedirects: 0,
      maxContentLength: 512 * 1024,
    });
    if (!Array.isArray(response.data)) return null;
    return response.data
      .filter((item): item is { login: string; contributions?: number; type?: string } =>
        typeof item?.login === "string" && Boolean(item.login.trim()) && item.type !== "Bot",
      )
      .map((item) => ({
        login: item.login.trim(),
        contributions: typeof item.contributions === "number" && Number.isFinite(item.contributions) ? item.contributions : 0,
      }));
  } catch {
    return null;
  }
};

export const fetchGitHubCompare = async (
  owner: string,
  repo: string,
  baseRef: string,
  headRef: string,
  httpClient: GitHubHttpClient = defaultHttpClient,
): Promise<GitHubCompareResult | null> => {
  assertSafeOwnerRepo(owner, repo);
  const safeBase = encodeURIComponent(baseRef);
  const safeHead = encodeURIComponent(headRef);
  const endpoint = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${safeBase}...${safeHead}`;

  try {
    const response = await httpClient.get<{
      status?: string;
      ahead_by?: number;
      behind_by?: number;
      total_commits?: number;
    }>(endpoint, {
      headers: githubHeaders(),
      timeout: 7_000,
      maxRedirects: 0,
      maxContentLength: 1024 * 1024,
    });

    return {
      status: typeof response.data?.status === "string" ? response.data.status : null,
      aheadBy: typeof response.data?.ahead_by === "number" ? response.data.ahead_by : 0,
      behindBy: typeof response.data?.behind_by === "number" ? response.data.behind_by : 0,
      totalCommits: typeof response.data?.total_commits === "number" ? response.data.total_commits : 0,
    };
  } catch {
    return null;
  }
};
