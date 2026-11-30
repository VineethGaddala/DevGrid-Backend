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
    },
  ) => Promise<{ data: T }>;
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
