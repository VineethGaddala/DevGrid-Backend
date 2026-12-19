import { describe, expect, it } from "vitest";
import { ProgressStatus, UserProjectStatus } from "../generated/prisma/client";
import {
  advanceProgressionAfterNodeMastery,
  advanceProgressionAfterProjectApproval,
  computeSequenceUnlockStates,
  isPathProgressionComplete,
  loadOrSyncUserPathProgress,
  syncProjectProgress,
  type UnifiedPathNodeRule,
} from "./projectProgressionService";

const lessonRule = (nodeId: string, order: number): UnifiedPathNodeRule => ({
  nodeId,
  nodeType: "LESSON",
  order,
  isProgressionRequirement: true,
  projectId: null,
  stage: null,
});

const projectRule = (
  nodeId: string,
  order: number,
  overrides: Partial<UnifiedPathNodeRule> = {},
): UnifiedPathNodeRule => ({
  nodeId,
  nodeType: "PROJECT",
  order,
  isProgressionRequirement: true,
  projectId: `proj-${nodeId}`,
  stage: "FS_0",
  ...overrides,
});

const pathNodeRow = (
  nodeId: string,
  order: number,
  nodeType: "LESSON" | "PROJECT",
  options: { isProgressionRequirement?: boolean; stage?: "FS_0" | "FS_1"; projectId?: string } = {},
) => ({
  nodeId,
  order,
  isProgressionRequirement: options.isProgressionRequirement ?? true,
  node: {
    id: nodeId,
    title: `Node ${order}`,
    nodeType,
    projectId: nodeType === "PROJECT" ? (options.projectId ?? `proj-${nodeId}`) : null,
    project: nodeType === "PROJECT"
      ? {
          id: options.projectId ?? `proj-${nodeId}`,
          slug: `slug-${nodeId}`,
          title: `Project ${order}`,
          description: "Project description",
          stage: options.stage ?? "FS_0",
          mode: "INDIVIDUAL" as const,
          status: "PUBLISHED" as const,
          isAiReviewPilot: false,
          requiresAutomatedTests: false,
          requiresGitHubActionsEvidence: false,
        }
      : null,
  },
});

describe("projectProgressionService", () => {
  it("unlocks required project only after preceding lesson completes and blocks next lesson until approved", () => {
    const rules = [
      lessonRule("n1", 1),
      projectRule("p1", 2, { isProgressionRequirement: true }),
      lessonRule("n2", 3),
    ];

    const whileLessonActive = computeSequenceUnlockStates(
      rules,
      new Map<string, ProgressStatus>([["n1", "ACTIVE"], ["p1", "LOCKED"], ["n2", "LOCKED"]]),
      new Map<string, UserProjectStatus>([["p1", "LOCKED"]]),
    );
    expect([...whileLessonActive.shouldUnlockNodeIds]).toEqual([]);
    expect([...whileLessonActive.shouldUnlockProjectNodeIds]).toEqual([]);

    const afterLessonMastered = computeSequenceUnlockStates(
      rules,
      new Map<string, ProgressStatus>([["n1", "COMPLETED"], ["p1", "LOCKED"], ["n2", "LOCKED"]]),
      new Map<string, UserProjectStatus>([["p1", "LOCKED"]]),
    );
    expect([...afterLessonMastered.shouldUnlockProjectNodeIds]).toEqual(["p1"]);
    expect([...afterLessonMastered.shouldUnlockNodeIds]).toEqual(["p1"]);

    const afterProjectApproved = computeSequenceUnlockStates(
      rules,
      new Map<string, ProgressStatus>([["n1", "COMPLETED"], ["p1", "COMPLETED"], ["n2", "LOCKED"]]),
      new Map<string, UserProjectStatus>([["p1", "APPROVED"]]),
    );
    expect([...afterProjectApproved.shouldUnlockNodeIds]).toEqual(["n2"]);
  });

  it("unlocks optional project together with the next required node so forward progress is never blocked", () => {
    const rules = [
      lessonRule("n1", 1),
      projectRule("p-opt", 2, { isProgressionRequirement: false }),
      lessonRule("n2", 3),
    ];

    const result = computeSequenceUnlockStates(
      rules,
      new Map<string, ProgressStatus>([["n1", "COMPLETED"], ["p-opt", "LOCKED"], ["n2", "LOCKED"]]),
      new Map<string, UserProjectStatus>([["p-opt", "LOCKED"]]),
    );

    expect([...result.shouldUnlockProjectNodeIds]).toEqual(["p-opt"]);
    expect([...result.shouldUnlockNodeIds].sort()).toEqual(["n2", "p-opt"]);
  });

  it("keeps FS_1 project locked until all required FS_0 projects are approved", () => {
    const rules = [
      lessonRule("n1", 1),
      projectRule("p-fs0", 2, { stage: "FS_0", isProgressionRequirement: true }),
      lessonRule("n2", 3),
      projectRule("p-fs1", 4, { stage: "FS_1", isProgressionRequirement: true }),
    ];

    const blockedByFs0 = computeSequenceUnlockStates(
      rules,
      new Map<string, ProgressStatus>([
        ["n1", "COMPLETED"],
        ["p-fs0", "ACTIVE"],
        ["n2", "COMPLETED"],
        ["p-fs1", "LOCKED"],
      ]),
      new Map<string, UserProjectStatus>([["p-fs0", "SUBMITTED"], ["p-fs1", "LOCKED"]]),
    );
    expect([...blockedByFs0.shouldUnlockProjectNodeIds]).toEqual([]);

    const unlockedFs1 = computeSequenceUnlockStates(
      rules,
      new Map<string, ProgressStatus>([
        ["n1", "COMPLETED"],
        ["p-fs0", "COMPLETED"],
        ["n2", "COMPLETED"],
        ["p-fs1", "LOCKED"],
      ]),
      new Map<string, UserProjectStatus>([["p-fs0", "APPROVED"], ["p-fs1", "LOCKED"]]),
    );
    expect([...unlockedFs1.shouldUnlockProjectNodeIds]).toEqual(["p-fs1"]);
  });

  it("ignores optional projects when determining path completion for Alumni", () => {
    expect(
      isPathProgressionComplete([
        { nodeType: "LESSON", nodeStatus: "COMPLETED", isProgressionRequirement: true },
        { nodeType: "PROJECT", nodeStatus: "ACTIVE", isProgressionRequirement: false, projectStatus: "NOT_SUBMITTED" },
        { nodeType: "PROJECT", nodeStatus: "COMPLETED", isProgressionRequirement: true, projectStatus: "APPROVED" },
      ]),
    ).toBe(true);

    expect(
      isPathProgressionComplete([
        { nodeType: "LESSON", nodeStatus: "COMPLETED", isProgressionRequirement: true },
        { nodeType: "PROJECT", nodeStatus: "ACTIVE", isProgressionRequirement: true, projectStatus: "UNDER_REVIEW" },
      ]),
    ).toBe(false);
  });

  it("uses createMany skipDuplicates in syncProjectProgress and unlocks the next node after project approval", async () => {
    const createManyCalls: unknown[] = [];
    const nodeUpdateManyCalls: unknown[] = [];
    const projectUpdateManyCalls: unknown[] = [];
    let progressFindCount = 0;

    const sequence = [
      pathNodeRow("n1", 1, "LESSON"),
      pathNodeRow("p-fs0", 2, "PROJECT", { stage: "FS_0", isProgressionRequirement: true }),
      pathNodeRow("p-fs1", 3, "PROJECT", { stage: "FS_1", isProgressionRequirement: true }),
    ];

    const tx = {
      pathNode: { findMany: async () => sequence },
      userNodeProgress: {
        findMany: async () => [
          { id: "np-1", nodeId: "n1", nodeTitle: "Node 1", order: 1, isProgressionRequirement: true, status: "COMPLETED" },
          { id: "np-fs0", nodeId: "p-fs0", nodeTitle: "Project 2", order: 2, isProgressionRequirement: true, status: "LOCKED" },
          { id: "np-fs1", nodeId: "p-fs1", nodeTitle: "Project 3", order: 3, isProgressionRequirement: true, status: "LOCKED" },
        ],
        updateMany: async (args: unknown) => {
          nodeUpdateManyCalls.push(args);
          return { count: 1 };
        },
      },
      userProjectProgress: {
        findMany: async () => {
          progressFindCount += 1;
          if (progressFindCount === 1) return [];
          return [
            { id: "upp-fs0", nodeId: "p-fs0", projectId: "proj-p-fs0", status: "LOCKED", approvedAt: null, latestSubmission: null },
            { id: "upp-fs1", nodeId: "p-fs1", projectId: "proj-p-fs1", status: "LOCKED", approvedAt: null, latestSubmission: null },
          ];
        },
        createMany: async (args: unknown) => {
          createManyCalls.push(args);
          return { count: 2 };
        },
        updateMany: async (args: unknown) => {
          projectUpdateManyCalls.push(args);
          return { count: 1 };
        },
      },
    };

    const synced = await syncProjectProgress(tx as never, "up-1", "path-1");
    expect(createManyCalls).toHaveLength(1);
    expect((createManyCalls[0] as { skipDuplicates: boolean }).skipDuplicates).toBe(true);
    expect(nodeUpdateManyCalls).toEqual([
      { where: { id: "np-fs0", status: "LOCKED" }, data: { status: "ACTIVE" } },
    ]);
    expect(projectUpdateManyCalls).toEqual([
      {
        where: { id: "upp-fs0", status: "LOCKED" },
        data: { status: "NOT_SUBMITTED", unlockedAt: expect.any(Date) },
      },
    ]);
    expect(synced.items.map((item) => ({ nodeId: item.nodeId, status: item.status }))).toEqual([
      { nodeId: "p-fs0", status: "NOT_SUBMITTED" },
      { nodeId: "p-fs1", status: "LOCKED" },
    ]);
  });

  it("loadOrSyncUserPathProgress skips $transaction when read state is already synced", async () => {
    let transactionCalled = false;
    const db = {
      $transaction: async () => {
        transactionCalled = true;
        throw new Error("Should not open write transaction");
      },
      pathNode: {
        findMany: async () => [
          pathNodeRow("n1", 1, "LESSON"),
          pathNodeRow("p1", 2, "PROJECT"),
        ],
      },
      userNodeProgress: {
        findMany: async () => [
          { id: "np-1", nodeId: "n1", nodeTitle: "React", order: 1, isProgressionRequirement: true, status: "COMPLETED" },
          { id: "np-2", nodeId: "p1", nodeTitle: "Project 2", order: 2, isProgressionRequirement: true, status: "ACTIVE" },
        ],
      },
      userProjectProgress: {
        findMany: async () => [
          { id: "upp-1", nodeId: "p1", projectId: "proj-p1", status: "NOT_SUBMITTED", approvedAt: null, latestSubmission: null },
        ],
      },
    };

    const synced = await loadOrSyncUserPathProgress(
      "up-1",
      "path-1",
      [
        { id: "n1", order: 1, nodeType: "LESSON", title: "React", icon: "code", technologies: ["React"], resources: [] },
        { id: "p1", order: 2, nodeType: "PROJECT", projectId: "proj-p1", isProgressionRequirement: true, title: "Project 2", icon: "code_blocks", technologies: [], resources: [] },
      ],
      db as never,
    );
    expect(transactionCalled).toBe(false);
    expect(synced.items[0]?.status).toBe("NOT_SUBMITTED");
  });

  it("advanceProgressionAfterNodeMastery unlocks required project and waits before unlocking next lesson", async () => {
    const nodeUpdateCalls: unknown[] = [];
    const projectUpdateCalls: unknown[] = [];
    const tx = {
      pathNode: {
        findMany: async () => [
          pathNodeRow("n1", 1, "LESSON"),
          pathNodeRow("p1", 2, "PROJECT", { isProgressionRequirement: true }),
          pathNodeRow("n2", 3, "LESSON"),
        ],
      },
      userNodeProgress: {
        findMany: async () => [
          { id: "np-1", nodeId: "n1", nodeTitle: "Node 1", order: 1, isProgressionRequirement: true, status: "COMPLETED" },
          { id: "np-p1", nodeId: "p1", nodeTitle: "Project 2", order: 2, isProgressionRequirement: true, status: "LOCKED" },
          { id: "np-2", nodeId: "n2", nodeTitle: "Node 3", order: 3, isProgressionRequirement: true, status: "LOCKED" },
        ],
        updateMany: async (args: unknown) => {
          nodeUpdateCalls.push(args);
          return { count: 1 };
        },
      },
      userProjectProgress: {
        findMany: async () => [
          { id: "upp-1", nodeId: "p1", projectId: "proj-p1", status: "LOCKED", approvedAt: null, latestSubmission: null },
        ],
        updateMany: async (args: unknown) => {
          projectUpdateCalls.push(args);
          return { count: 1 };
        },
      },
    };

    const outcome = await advanceProgressionAfterNodeMastery(
      tx as never,
      "up-1",
      "path-1",
      { id: "np-1", nodeId: "n1", order: 1 },
    );
    expect(outcome).toEqual({
      canAdvance: true,
      unlockedNextNodeId: "p1",
      isPathCompleted: false,
    });
    expect(nodeUpdateCalls).toEqual([
      { where: { id: "np-p1", status: "LOCKED" }, data: { status: "ACTIVE" } },
    ]);
    expect(projectUpdateCalls).toEqual([
      {
        where: { id: "upp-1", status: "LOCKED" },
        data: { status: "NOT_SUBMITTED", unlockedAt: expect.any(Date) },
      },
    ]);
  });

  it("advanceProgressionAfterProjectApproval completes the project node and unlocks the next lesson", async () => {
    const nodeStatuses = { n1: "COMPLETED" as ProgressStatus, p1: "ACTIVE" as ProgressStatus, n2: "LOCKED" as ProgressStatus };
    const tx = {
      pathNode: {
        findMany: async () => [
          pathNodeRow("n1", 1, "LESSON"),
          pathNodeRow("p1", 2, "PROJECT", { isProgressionRequirement: true }),
          pathNodeRow("n2", 3, "LESSON"),
        ],
      },
      userNodeProgress: {
        findUnique: async () => ({
          id: "np-p1",
          nodeId: "p1",
          nodeTitle: "Project 2",
          order: 2,
          isProgressionRequirement: true,
          status: nodeStatuses.p1,
        }),
        update: async () => {
          nodeStatuses.p1 = "COMPLETED";
          return {
            id: "np-p1",
            nodeId: "p1",
            nodeTitle: "Project 2",
            order: 2,
            isProgressionRequirement: true,
            status: "COMPLETED",
          };
        },
        findMany: async () => [
          { id: "np-1", nodeId: "n1", nodeTitle: "Node 1", order: 1, isProgressionRequirement: true, status: nodeStatuses.n1 },
          { id: "np-p1", nodeId: "p1", nodeTitle: "Project 2", order: 2, isProgressionRequirement: true, status: nodeStatuses.p1 },
          { id: "np-2", nodeId: "n2", nodeTitle: "Node 3", order: 3, isProgressionRequirement: true, status: nodeStatuses.n2 },
        ],
        updateMany: async () => {
          nodeStatuses.n2 = "ACTIVE";
          return { count: 1 };
        },
      },
      userProjectProgress: {
        findMany: async () => [
          { id: "upp-1", nodeId: "p1", projectId: "proj-p1", status: "APPROVED", approvedAt: new Date(), latestSubmission: null },
        ],
      },
    };

    const result = await advanceProgressionAfterProjectApproval(tx as never, "up-1", "path-1", "p1");

    expect(result.completedNode).toEqual({
      id: "np-p1",
      nodeId: "p1",
      nodeTitle: "Project 2",
      order: 2,
      isProgressionRequirement: true,
    });
    expect(result.unlockedNextNodeId).toBe("n2");
    expect(result.isPathCompleted).toBe(false);
  });
});
