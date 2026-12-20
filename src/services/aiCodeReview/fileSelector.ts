import type { RepoTreeEntry } from "../githubRepoService";

const IGNORED_DIRECTORY_SEGMENTS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".nuxt",
  "out",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  "vendor",
  "target",
  ".turbo",
  ".cache",
]);

const IGNORED_EXACT_NAMES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "composer.lock",
  "cargo.lock",
  "poetry.lock",
  "gemfile.lock",
  ".ds_store",
  "thumbs.db",
]);

const IGNORED_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".ico",
  ".bmp",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".7z",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".mp4",
  ".mp3",
  ".wav",
  ".mov",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".pyc",
  ".class",
  ".jar",
  ".db",
  ".sqlite",
  ".lock",
]);

const MAX_BLOB_SIZE_BYTES = 500_000; // 500 KB max blob size

export type FileBucket = "MANIFEST_CI_DOCS" | "BACKEND" | "FRONTEND" | "TESTS" | "OTHER" | "DEPRIORITIZED";

const getExtension = (path: string) => {
  const base = path.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot).toLowerCase() : "";
};

export const isReviewableRepoPath = (entry: RepoTreeEntry): boolean => {
  const normalized = entry.path.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || entry.size <= 0 || entry.size > MAX_BLOB_SIZE_BYTES) return false;

  const segments = normalized.split("/");
  const lowerSegments = segments.map((segment) => segment.toLowerCase());
  const fileName = lowerSegments[lowerSegments.length - 1] ?? "";

  if (lowerSegments.slice(0, -1).some((segment) => IGNORED_DIRECTORY_SEGMENTS.has(segment))) {
    return false;
  }
  if (IGNORED_EXACT_NAMES.has(fileName)) return false;
  if (fileName === ".env" || (fileName.startsWith(".env.") && !fileName.endsWith(".example") && !fileName.endsWith(".sample"))) {
    return false;
  }
  if (fileName.endsWith(".min.js") || fileName.endsWith(".min.css") || fileName.endsWith(".map")) {
    return false;
  }
  if (IGNORED_EXTENSIONS.has(getExtension(fileName))) return false;

  return true;
};

export const filterReviewableTreeEntries = (entries: RepoTreeEntry[]): RepoTreeEntry[] =>
  entries.filter(isReviewableRepoPath);

export interface SelectPriorityFilesOptions {
  prioritizeTests?: boolean;
  prioritizeCi?: boolean;
}

export const classifyRepoPath = (
  filePath: string,
  options: SelectPriorityFilesOptions = {},
): { bucket: FileBucket; score: number } => {
  const lower = filePath.toLowerCase();
  const base = lower.split("/").pop() ?? lower;
  const prioritizeTests = options.prioritizeTests ?? true;
  const prioritizeCi = options.prioritizeCi ?? true;

  if (lower.startsWith(".github/workflows/")) {
    return prioritizeCi
      ? { bucket: "MANIFEST_CI_DOCS", score: 95 }
      : { bucket: "DEPRIORITIZED", score: 10 };
  }

  // Manifests, README, Schema, Docker
  if (
    base === "readme.md"
    || base === "readme"
    || base === "package.json"
    || base === "tsconfig.json"
    || lower.endsWith("prisma/schema.prisma")
    || base === "dockerfile"
    || base.startsWith("docker-compose")
    || base === "requirements.txt"
    || base === "pyproject.toml"
    || base === "go.mod"
    || base === "pom.xml"
  ) {
    let score = 50;
    if (base.startsWith("readme")) score = 100;
    else if (base === "package.json") score = lower === "package.json" ? 92 : 88;
    else if (lower.endsWith("prisma/schema.prisma")) score = 90;
    else if (base === "dockerfile" || base.startsWith("docker-compose")) score = 80;
    return { bucket: "MANIFEST_CI_DOCS", score };
  }

  // Tests
  if (
    /\.(test|spec)\.[a-z0-9]+$/i.test(lower)
    || lower.includes("/__tests__/")
    || lower.startsWith("tests/")
    || lower.startsWith("test/")
  ) {
    return prioritizeTests
      ? { bucket: "TESTS", score: 65 }
      : { bucket: "DEPRIORITIZED", score: 10 };
  }

  // Frontend files (checked before backend keywords so frontend/src/api/* stays FRONTEND)
  if (
    /\.(tsx|jsx|vue|svelte)$/i.test(lower)
    || /(^|\/)(frontend|client)(\/|$)/i.test(lower)
    || /(^|\/)(pages|components|views|hooks|store|context)(\/|$)/i.test(lower)
    || base === "index.html"
  ) {
    let score = 55;
    if (/(app|main|router|routes)\.(tsx|jsx|ts|js)$/i.test(lower)) score += 22;
    if (/pages?\//i.test(lower)) score += 15;
    if (/auth|login|api|service/i.test(lower)) score += 12;
    return { bucket: "FRONTEND", score };
  }

  // Backend files
  if (
    /(^|\/)(backend|server|api|routes?|controllers?|services?|models?|middlewares?|validators?|schemas?|db|prisma|migrations)(\/|$)/i.test(
      lower,
    )
    || /(^|\/)(server|index|app|main)\.(ts|js|py|go|java)$/i.test(lower)
  ) {
    let score = 60;
    if (/auth|security|middleware|validation/i.test(lower)) score += 25;
    if (/route|controller|service|model|schema/i.test(lower)) score += 18;
    if (/^(backend\/src\/|server\/|src\/)?(index|app|server)\.(ts|js|py)$/i.test(lower)) score += 20;
    return { bucket: "BACKEND", score };
  }

  // Other source/config files
  let score = 30;
  if (/\.(ts|js|py|go|java|rb|rs|sql|ya?ml)$/i.test(lower)) score += 15;
  if (/\.css$/i.test(lower)) score -= 5;
  return { bucket: "OTHER", score };
};

export const selectPriorityFiles = (
  entries: RepoTreeEntry[],
  maxFiles = 28,
  options: SelectPriorityFilesOptions = {},
): string[] => {
  const buckets: Record<FileBucket, Array<{ path: string; score: number }>> = {
    MANIFEST_CI_DOCS: [],
    BACKEND: [],
    FRONTEND: [],
    TESTS: [],
    OTHER: [],
    DEPRIORITIZED: [],
  };

  for (const entry of entries) {
    const { bucket, score } = classifyRepoPath(entry.path, options);
    buckets[bucket].push({ path: entry.path, score });
  }

  for (const key of Object.keys(buckets) as FileBucket[]) {
    buckets[key].sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  }

  const selected: string[] = [];
  const seen = new Set<string>();
  const pushItem = (path: string | undefined) => {
    if (!path || seen.has(path) || selected.length >= maxFiles) return false;
    seen.add(path);
    selected.push(path);
    return true;
  };

  // Reserve top manifest/CI/doc files first (up to 6)
  for (const item of buckets.MANIFEST_CI_DOCS.slice(0, 6)) {
    pushItem(item.path);
  }

  // Round-robin across Backend, Frontend, Tests, remaining Manifests, and Other
  const roundRobinQueues: Array<{ items: Array<{ path: string }>; cursor: number }> = [
    { items: buckets.BACKEND, cursor: 0 },
    { items: buckets.FRONTEND, cursor: 0 },
    { items: buckets.TESTS, cursor: 0 },
    { items: buckets.MANIFEST_CI_DOCS.slice(6), cursor: 0 },
    { items: buckets.OTHER, cursor: 0 },
  ];

  while (selected.length < maxFiles) {
    let addedInPass = false;
    for (const queue of roundRobinQueues) {
      while (queue.cursor < queue.items.length) {
        const next = queue.items[queue.cursor];
        queue.cursor += 1;
        if (pushItem(next?.path)) {
          addedInPass = true;
          break;
        }
      }
      if (selected.length >= maxFiles) break;
    }
    if (!addedInPass) break;
  }

  for (const item of buckets.DEPRIORITIZED) {
    if (selected.length >= maxFiles) break;
    pushItem(item.path);
  }

  return selected;
};

export const chunkFilesIntoBatches = <T extends { content: string }>(
  files: T[],
  batchCharBudget = 50_000,
  maxBatches = 4,
): T[][] => {
  if (!files.length) return [];

  const batches: T[][] = [];
  let current: T[] = [];
  let currentChars = 0;

  for (const file of files) {
    const fileLen = file.content.length;
    if (current.length > 0 && currentChars + fileLen > batchCharBudget && batches.length + 1 < maxBatches) {
      batches.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(file);
    currentChars += fileLen;
  }

  if (current.length > 0) {
    batches.push(current);
  }

  return batches;
};
