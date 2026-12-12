import { describe, expect, it, vi } from "vitest";
import { syncSharedPathNodes } from "./pathNodeLibraryService";

describe("syncSharedPathNodes", () => {
  it("updates retained LearningResources in place, deletes changed video assessments, and archives removed ones", async () => {
    const resourceUpdates: unknown[] = [];
    const resourceDeletes: unknown[] = [];
    const resourceCreates: unknown[] = [];
    const assessmentUpdates: unknown[] = [];
    const assessmentDeletes: unknown[] = [];
    const attemptUpdateManys: unknown[] = [];

    const tx = {
      learningNode: {
        findUnique: vi.fn().mockResolvedValue({ roleId: "role-1", nodeType: "LESSON" }),
        update: vi.fn().mockResolvedValue({}),
        create: vi.fn(),
      },
      learningResource: {
        findMany: vi.fn().mockResolvedValue([{ id: "res-keep" }, { id: "res-removed" }]),
        deleteMany: vi.fn().mockImplementation(async (args: unknown) => {
          resourceDeletes.push(args);
          return { count: 1 };
        }),
        update: vi.fn().mockImplementation(async (args: unknown) => {
          resourceUpdates.push(args);
          return {};
        }),
        createMany: vi.fn().mockImplementation(async (args: unknown) => {
          resourceCreates.push(args);
          return { count: 1 };
        }),
        findUnique: vi.fn().mockImplementation(async ({ where }: { where: { id: string } }) => {
          if (where.id === "res-keep") {
            return {
              id: "res-keep",
              url: "https://example.com/new-video",
              type: "VIDEO",
              node: { id: "node-1", technologies: ["React", "TypeScript"] },
            };
          }
          return null;
        }),
      },
      pathNode: {
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      resourceAssessment: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "assess-keep",
            nodeId: "node-1",
            resourceId: "res-keep",
            resourceUrlSnapshot: "https://example.com/old-video",
            nodeTechnologies: ["React"],
          },
          {
            id: "assess-removed",
            nodeId: "node-1",
            resourceId: "res-removed",
            resourceUrlSnapshot: "https://example.com/removed-video",
            nodeTechnologies: ["React"],
          },
        ]),
        update: vi.fn().mockImplementation(async (args: unknown) => {
          assessmentUpdates.push(args);
          return {};
        }),
        delete: vi.fn().mockImplementation(async (args: unknown) => {
          assessmentDeletes.push(args);
          return {};
        }),
      },
      assessmentAttempt: {
        updateMany: vi.fn().mockImplementation(async (args: unknown) => {
          attemptUpdateManys.push(args);
          return { count: 1 };
        }),
      },
    };

    await syncSharedPathNodes(tx as never, "path-1", "role-1", [
      {
        id: "node-1",
        order: 1,
        nodeType: "LESSON",
        title: "Frontend",
        icon: "code",
        technologies: ["React", "TypeScript"],
        resources: [
          {
            id: "res-keep",
            title: "React Intro",
            url: "https://example.com/new-video",
            type: "VIDEO",
            isPrimary: true,
          },
          {
            id: "res-new",
            title: "Docs",
            url: "https://react.dev",
            type: "DOCUMENTATION",
            isPrimary: false,
          },
        ],
      },
    ]);

    expect(resourceDeletes).toEqual([
      { where: { nodeId: "node-1", id: { notIn: ["res-keep", "res-new"] } } },
    ]);
    expect(resourceUpdates).toEqual([
      {
        where: { id: "res-keep" },
        data: {
          title: "React Intro",
          url: "https://example.com/new-video",
          type: "VIDEO",
          isPrimary: true,
        },
      },
    ]);
    expect(resourceCreates).toEqual([
      {
        data: [
          {
            id: "res-new",
            nodeId: "node-1",
            title: "Docs",
            url: "https://react.dev",
            type: "DOCUMENTATION",
            isPrimary: false,
          },
        ],
      },
    ]);
    expect(assessmentDeletes).toEqual([
      { where: { id: "assess-keep" } },
    ]);
    expect(assessmentUpdates).toEqual([
      {
        where: { id: "assess-removed" },
        data: {
          status: "ARCHIVED",
          publishedAt: null,
          publishedById: null,
        },
      },
    ]);
    expect(attemptUpdateManys).toEqual([
      { where: { resourceAssessmentId: "assess-removed", status: "IN_PROGRESS" }, data: { status: "INVALIDATED" } },
    ]);
  });
});
