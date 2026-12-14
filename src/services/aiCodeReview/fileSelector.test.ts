import { describe, expect, it } from "vitest";
import {
  chunkFilesIntoBatches,
  filterReviewableTreeEntries,
  selectPriorityFiles,
} from "./fileSelector";

describe("fileSelector", () => {
  it("filters out node_modules, lockfiles, env secrets, build outputs, and binaries", () => {
    const entries = [
      { path: "README.md", size: 1200 },
      { path: "package.json", size: 800 },
      { path: "package-lock.json", size: 250_000 },
      { path: "node_modules/express/index.js", size: 3000 },
      { path: "dist/index.js", size: 15000 },
      { path: ".env", size: 120 },
      { path: ".env.example", size: 120 },
      { path: "public/logo.png", size: 4000 },
      { path: "src/server.ts", size: 1800 },
      { path: "empty.txt", size: 0 },
    ];

    const filtered = filterReviewableTreeEntries(entries);
    expect(filtered.map((item) => item.path)).toEqual([
      "README.md",
      "package.json",
      ".env.example",
      "src/server.ts",
    ]);
  });

  it("balances manifests, backend, frontend, and tests within maxFiles cap", () => {
    const entries = [
      { path: "README.md", size: 500 },
      { path: "package.json", size: 500 },
      { path: ".github/workflows/ci.yml", size: 400 },
      ...Array.from({ length: 15 }, (_, idx) => ({
        path: `frontend/src/components/Comp${idx}.tsx`,
        size: 600,
      })),
      { path: "backend/src/routes/authRoutes.ts", size: 700 },
      { path: "backend/src/controllers/taskController.ts", size: 900 },
      { path: "backend/src/middleware/authMiddleware.ts", size: 600 },
      { path: "backend/src/tests/task.test.ts", size: 500 },
    ];

    const selected = selectPriorityFiles(entries, 10);
    expect(selected).toHaveLength(10);
    expect(selected).toContain("README.md");
    expect(selected).toContain(".github/workflows/ci.yml");
    expect(selected).toContain("backend/src/middleware/authMiddleware.ts");
    expect(selected).toContain("backend/src/tests/task.test.ts");
    expect(selected.some((path) => path.startsWith("frontend/"))).toBe(true);
  });

  it("chunks large file lists into bounded character batches for map-reduce", () => {
    const files = [
      { path: "a.ts", content: "a".repeat(600) },
      { path: "b.ts", content: "b".repeat(600) },
      { path: "c.ts", content: "c".repeat(600) },
    ];

    const batches = chunkFilesIntoBatches(files, 1000, 4);
    expect(batches).toHaveLength(3);
    expect(batches.map((b) => b[0]?.path)).toEqual(["a.ts", "b.ts", "c.ts"]);
  });

  it("deprioritizes tests and CI files when optional review checks are disabled", () => {
    const entries = [
      { path: "README.md", size: 500 },
      { path: ".github/workflows/ci.yml", size: 400 },
      { path: "src/App.tsx", size: 800 },
      { path: "src/components/Hero.tsx", size: 800 },
      { path: "src/App.test.tsx", size: 500 },
    ];

    const selected = selectPriorityFiles(entries, 3, {
      prioritizeTests: false,
      prioritizeCi: false,
    });
    expect(selected).toEqual(["README.md", "src/App.tsx", "src/components/Hero.tsx"]);
  });
});
