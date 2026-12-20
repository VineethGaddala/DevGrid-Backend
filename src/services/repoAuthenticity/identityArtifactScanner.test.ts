import { describe, expect, it } from "vitest";
import { scanIdentityArtifacts } from "./identityArtifactScanner";

describe("identityArtifactScanner", () => {
  it("passes clean artifacts matching the student's GitHub login, verified email, or name", () => {
    const result = scanIdentityArtifacts(
      [
        {
          path: "package.json",
          content: JSON.stringify({
            name: "my-app",
            author: "Vinit Kumar <vinit@college.edu>",
            repository: "https://github.com/vinitdev/my-app",
            homepage: "https://github.com/vinitdev/my-app#readme",
          }),
        },
        {
          path: "LICENSE",
          content: "MIT License\n\nCopyright (c) 2026 Vinit Kumar\n",
        },
        {
          path: "README.md",
          content: "# My App\nRepo: https://github.com/vinitdev/my-app\nBadge: https://github.com/shields/badge",
        },
      ],
      {
        expectedGitHubLogin: "vinitdev",
        verifiedEmails: ["vinit@college.edu"],
        studentFullName: "Vinit Kumar",
      },
    );

    expect(result.checkedFiles).toEqual(["package.json", "LICENSE", "README.md"]);
    expect(result.suspiciousMatches).toEqual([]);
  });

  it("flags mismatched author, repository URL, LICENSE copyright, and README links", () => {
    const result = scanIdentityArtifacts(
      [
        {
          path: "backend/package.json",
          content: JSON.stringify({
            name: "stolen-api",
            author: "Original Developer <orig@other.dev>",
            repository: { type: "git", url: "https://github.com/other-author/cool-project.git" },
          }),
        },
        {
          path: "LICENSE",
          content: "MIT License\nCopyright (c) 2024 Original Developer",
        },
        {
          path: "README.md",
          content: "Built from https://github.com/tutorial-creator/ecommerce-starter",
        },
      ],
      {
        expectedGitHubLogin: "student123",
        verifiedEmails: ["student@devgrid.io"],
        studentFullName: "Student User",
      },
    );

    expect(result.suspiciousMatches.length).toBeGreaterThanOrEqual(4);
    expect(result.suspiciousMatches.map((m) => m.file)).toEqual(
      expect.arrayContaining(["backend/package.json", "LICENSE", "README.md"]),
    );
  });

  it("rejects short-prefix and shared single-word false positives in identity matching", () => {
    const result = scanIdentityArtifacts(
      [
        {
          path: "package.json",
          content: JSON.stringify({
            name: "copied-project",
            author: "Devops Engineer <devops@other.org>",
          }),
        },
        {
          path: "LICENSE",
          content: "MIT License\nCopyright (c) 2025 Ravi Kumar",
        },
      ],
      {
        expectedGitHubLogin: "dev",
        verifiedEmails: ["dev@gmail.com"],
        studentFullName: "Dev Kumar",
      },
    );

    expect(result.suspiciousMatches.length).toBeGreaterThanOrEqual(2);
    expect(result.suspiciousMatches.map((m) => m.file)).toEqual(
      expect.arrayContaining(["package.json", "LICENSE"]),
    );
  });
});
