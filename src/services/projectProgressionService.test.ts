import { describe, expect, it } from "vitest";
import { UserProjectStatus } from "../generated/prisma/client";
import {
  advanceProgressionAfterNodeMastery,
  advanceProgressionAfterProjectApproval,
  canNodeAdvancePastProjects,
  evaluateProjectUnlocked,
  isPathProgressionComplete,
  loadOrSyncUserPathProgress,
  syncProjectProgress,
  type NodeProgressState,
  type PathProjectProgressRule,
} from "./projectProgressionService";

const node = (nodeId: string, order: number, status: NodeProgressState["status"]): NodeProgressState => ({
  id: `np-${nodeId}`,
  nodeId,
  nodeTitle: `Node ${order}`,
  order,
  status,
});

const pathProject = (overrides: Partial<PathProjectProgressRule> = {}): PathProjectProgressRule => ({
  id: "pp-1",
  projectId: "proj-1",
  nodeId: null,
  order: 1,
  stage: "FS_0",
  isProgressionRequirement: true,
  requireNodeAssessmentBeforeSubmit: false,
  ...overrides,
});

describe("projectProgressionService", () => {
  it("unlocks node-linked projects when node is ACTIVE (or COMPLETED when assessment required first)", () => {
    const reactNode = node("react", 1, "ACTIVE");
    const map = new Map([["react", reactNode]]);

    expect(
      evaluateProjectUnlocked(
        pathProject({ nodeId: "react", requireNodeAssessmentBeforeSubmit: false }),
        map,
        false,
        true,
        true,
      ),
    ).toBe(true);

    expect(
      evaluateProjectUnlocked(
        pathProject({ nodeId: "react", requireNodeAssessmentBeforeSubmit: true }),
        map,
        false,
        true,
        true,
      ),
    ).toBe(false);
  });

  it("gates path-level FS-0 and FS-1 milestones properly", () => {
    const map = new Map([["n1", node("n1", 1, "COMPLETED")]]);
    const fs0 = pathProject({ id: "pp-fs0", stage: "FS_0", order: 1, nodeId: null });
    const fs1 = pathProject({ id: "pp-fs1", stage: "FS_1", order: 2, nodeId: null });

    expect(evaluateProjectUnlocked(fs0, map, false, true, true)).toBe(false);
    expect(evaluateProjectUnlocked(fs0, map, true, true, true)).toBe(true);
    expect(evaluateProjectUnlocked(fs1, map, true, false, false)).toBe(false);
    expect(evaluateProjectUnlocked(fs1, map, true, true, true)).toBe(true);
  });

  it("blocks next node advancement when a node-linked required project is not approved", () => {
    const requiredProject = pathProject({ id: "pp-req", nodeId: "react", isProgressionRequirement: true });
    const optionalProject = pathProject({ id: "pp-opt", nodeId: "node", isProgressionRequirement: false });

    const pendingStatuses = new Map<string, UserProjectStatus>([
      ["pp-req", "SUBMITTED"],
      ["pp-opt", "NOT_SUBMITTED"],
    ]);
    expect(canNodeAdvancePastProjects("react", [requiredProject, optionalProject], pendingStatuses)).toBe(false);
    expect(canNodeAdvancePastProjects("node", [requiredProject, optionalProject], pendingStatuses)).toBe(true);

    const approvedStatuses = new Map<string, UserProjectStatus>([
      ["pp-req", "APPROVED"],
      ["pp-opt", "NOT_SUBMITTED"],
    ]);
    expect(canNodeAdvancePastProjects("react", [requiredProject, optionalProject], approvedStatuses)).toBe(true);
  });

  it("keeps paths without projects backward-compatible and gates Alumni on required projects", () => {
    expect(isPathProgressionComplete(["COMPLETED", "COMPLETED"], [], new Map())).toBe(true);
    expect(isPathProgressionComplete(["COMPLETED", "ACTIVE"], [], new Map())).toBe(false);

    const req = pathProject({ id: "pp-1", isProgressionRequirement: true });
    expect(
      isPathProgressionComplete(
        ["COMPLETED", "COMPLETED"],
        [req],
        new Map<string, UserProjectStatus>([["pp-1", "UNDER_REVIEW"]]),
      ),
    ).toBe(false);
    expect(
      isPathProgressionComplete(
        ["COMPLETED", "COMPLETED"],
        [req],
        new Map<string, UserProjectStatus>([["pp-1", "APPROVED"]]),
      ),
    ).toBe(true);
  });

  it("uses createMany skipDuplicates in syncProjectProgress and avoids FS_1/FS_0 mutual deadlock", async () => {
    const createManyCalls: unknown[] = [];
    const updateManyCalls: unknown[] = [];
    let progressFindCount = 0;

    const pathProjects = [
      {
        id: "pp-fs1",
        projectId: "proj-fs1",
        nodeId: null,
        order: 1,
        stage: "FS_1",
        isProgressionRequirement: true,
        requireNodeAssessmentBeforeSubmit: false,
        project: {
          id: "proj-fs1",
          slug: "fs1",
          title: "FS1",
          description: "FS1",
          stage: "FS_1",
          mode: "INDIVIDUAL",
          status: "PUBLISHED",
          isAiReviewPilot: false,
          requiresGitHubActionsEvidence: false,
        },
        node: null,
      },
      {
        id: "pp-fs0",
        projectId: "proj-fs0",
        nodeId: null,
        order: 2,
        stage: "FS_0",
        isProgressionRequirement: true,
        requireNodeAssessmentBeforeSubmit: false,
        project: {
          id: "proj-fs0",
          slug: "fs0",
          title: "FS0",
          description: "FS0",
          stage: "FS_0",
          mode: "INDIVIDUAL",
          status: "PUBLISHED",
          isAiReviewPilot: false,
          requiresGitHubActionsEvidence: false,
        },
        node: null,
      },
    ];

    const tx = {
      pathProject: { findMany: async () => pathProjects },
      userNodeProgress: {
        findMany: async () => [
          { id: "np-1", nodeId: "n1", nodeTitle: "Node 1", order: 1, status: "COMPLETED" },
        ],
      },
      userProjectProgress: {
        findMany: async () => {
          progressFindCount += 1;
          if (progressFindCount === 1) return [];
          return [
            {
              id: "upp-fs1",
              pathProjectId: "pp-fs1",
              status: "LOCKED",
              approvedAt: null,
              latestSubmission: null,
            },
            {
              id: "upp-fs0",
              pathProjectId: "pp-fs0",
              status: "NOT_SUBMITTED",
              approvedAt: null,
              latestSubmission: null,
            },
          ];
        },
        createMany: async (args: unknown) => {
          createManyCalls.push(args);
          return { count: 2 };
        },
        updateMany: async (args: unknown) => {
          updateManyCalls.push(args);
          return { count: 1 };
        },
      },
    };

    const synced = await syncProjectProgress(tx as never, "up-1", "path-1");
    expect(createManyCalls).toHaveLength(1);
    expect((createManyCalls[0] as { skipDuplicates: boolean }).skipDuplicates).toBe(true);
    expect(updateManyCalls).toHaveLength(0);
    expect(synced.items.map((item) => ({ id: item.pathProject.id, status: item.status }))).toEqual([
      { id: "pp-fs1", status: "LOCKED" },
      { id: "pp-fs0", status: "NOT_SUBMITTED" },
    ]);
  });

  it("reconciles stale LOCKED UserNodeProgress to ACTIVE when blocking project was removed", async () => {
    const nodeUpdateManyCalls: unknown[] = [];
    const tx = {
      pathProject: { findMany: async () => [] },
      userNodeProgress: {
        findMany: async () => [
          { id: "np-1", nodeId: "n1", nodeTitle: "Node 1", order: 1, status: "COMPLETED" },
          { id: "np-2", nodeId: "n2", nodeTitle: "Node 2", order: 2, status: "LOCKED" },
        ],
        updateMany: async (args: unknown) => {
          nodeUpdateManyCalls.push(args);
          return { count: 1 };
        },
      },
      userProjectProgress: {
        findMany: async () => [],
      },
    };

    const synced = await syncProjectProgress(tx as never, "up-1", "path-1");
    expect(nodeUpdateManyCalls).toEqual([
      { where: { id: "np-2", status: "LOCKED" }, data: { status: "ACTIVE" } },
    ]);
    expect(synced.unlockedNodeIds).toEqual(["n2"]);
    expect(synced.nodeProgress.find((n) => n.nodeId === "n2")?.status).toBe("ACTIVE");
  });

  it("loadOrSyncUserPathProgress skips $transaction when read state is already synced", async () => {
    let transactionCalled = false;
    const db = {
      $transaction: async () => {
        transactionCalled = true;
        throw new Error("Should not open write transaction");
      },
      pathProject: {
        findMany: async () => [
          {
            id: "pp-1",
            projectId: "proj-1",
            nodeId: "n1",
            order: 1,
            stage: "FS_0",
            isProgressionRequirement: true,
            requireNodeAssessmentBeforeSubmit: false,
            project: {
              id: "proj-1",
              slug: "p1",
              title: "P1",
              description: "P1",
              stage: "FS_0",
              mode: "INDIVIDUAL",
              status: "PUBLISHED",
              isAiReviewPilot: false,
              requiresGitHubActionsEvidence: false,
            },
            node: { id: "n1", title: "React" },
          },
        ],
      },
      userNodeProgress: {
        findMany: async () => [
          { id: "np-1", nodeId: "n1", nodeTitle: "React", order: 1, status: "ACTIVE" },
        ],
      },
      userProjectProgress: {
        findMany: async () => [
          {
            id: "upp-1",
            pathProjectId: "pp-1",
            status: "NOT_SUBMITTED",
            approvedAt: null,
            latestSubmission: null,
          },
        ],
      },
    };

    const synced = await loadOrSyncUserPathProgress(
      "up-1",
      "path-1",
      [{ id: "n1", order: 1, title: "React", icon: "code", technologies: [], resources: [] }],
      db as never,
    );
    expect(transactionCalled).toBe(false);
    expect(synced.items[0]?.status).toBe("NOT_SUBMITTED");
  });

  it("advanceProgressionAfterNodeMastery blocks next node until required project is approved", async () => {
    const nodeUpdateCalls: unknown[] = [];
    const buildTx = (projectStatus: UserProjectStatus) => ({
      pathProject: {
        findMany: async () => [
          {
            id: "pp-1",
            projectId: "proj-1",
            nodeId: "n1",
            order: 1,
            stage: "FS_0",
            isProgressionRequirement: true,
            requireNodeAssessmentBeforeSubmit: false,
            project: {
              id: "proj-1",
              slug: "p1",
              title: "P1",
              description: "P1",
              stage: "FS_0",
              mode: "INDIVIDUAL",
              status: "PUBLISHED",
              isAiReviewPilot: false,
              requiresGitHubActionsEvidence: false,
            },
            node: { id: "n1", title: "Node 1" },
          },
        ],
      },
      userNodeProgress: {
        findMany: async () => [
          { id: "np-1", nodeId: "n1", nodeTitle: "Node 1", order: 1, status: "COMPLETED" },
          { id: "np-2", nodeId: "n2", nodeTitle: "Node 2", order: 2, status: "LOCKED" },
        ],
        updateMany: async (args: unknown) => {
          nodeUpdateCalls.push(args);
          return { count: 1 };
        },
      },
      userProjectProgress: {
        findMany: async () => [
          {
            id: "upp-1",
            pathProjectId: "pp-1",
            status: projectStatus,
            approvedAt: null,
            latestSubmission: null,
          },
        ],
      },
    });

    const blocked = await advanceProgressionAfterNodeMastery(
      buildTx("SUBMITTED") as never,
      "up-1",
      "path-1",
      { id: "np-1", nodeId: "n1", order: 1 },
    );
    expect(blocked).toEqual({
      canAdvance: false,
      unlockedNextNodeId: null,
      isPathCompleted: false,
    });
    expect(nodeUpdateCalls).toHaveLength(0);

    const unblocked = await advanceProgressionAfterNodeMastery(
      buildTx("APPROVED") as never,
      "up-1",
      "path-1",
      { id: "np-1", nodeId: "n1", order: 1 },
    );
    expect(unblocked).toEqual({
      canAdvance: true,
      unlockedNextNodeId: "n2",
      isPathCompleted: false,
    });
    expect(nodeUpdateCalls).toEqual([
      { where: { id: "np-2", status: "LOCKED" }, data: { status: "ACTIVE" } },
    ]);
  });

  it("advanceProgressionAfterProjectApproval completes node without assessments and computes path completion", async () => {
    const nodeStatuses = { n1: "ACTIVE" as "ACTIVE" | "COMPLETED" };
    const tx = {
      userNodeProgress: {
        findUnique: async () => ({
          id: "np-1",
          nodeId: "n1",
          nodeTitle: "React",
          order: 1,
          status: nodeStatuses.n1,
        }),
        update: async () => {
          nodeStatuses.n1 = "COMPLETED";
          return { id: "np-1", nodeId: "n1", nodeTitle: "React", order: 1, status: "COMPLETED" };
        },
        findMany: async () => [
          { id: "np-1", nodeId: "n1", nodeTitle: "React", order: 1, status: nodeStatuses.n1 },
        ],
        updateMany: async () => ({ count: 0 }),
      },
      resourceAssessment: {
        count: async () => 0,
      },
      pathProject: {
        findMany: async () => [
          {
            id: "pp-1",
            projectId: "proj-1",
            nodeId: "n1",
            order: 1,
            stage: "FS_0",
            isProgressionRequirement: true,
            requireNodeAssessmentBeforeSubmit: false,
            project: {
              id: "proj-1",
              slug: "p1",
              title: "P1",
              description: "P1",
              stage: "FS_0",
              mode: "INDIVIDUAL",
              status: "PUBLISHED",
              isAiReviewPilot: false,
              requiresGitHubActionsEvidence: false,
            },
            node: { id: "n1", title: "React" },
          },
        ],
      },
      userProjectProgress: {
        findMany: async () => [
          {
            id: "upp-1",
            pathProjectId: "pp-1",
            status: "APPROVED",
            approvedAt: new Date(),
            latestSubmission: null,
          },
        ],
      },
    };

    const result = await advanceProgressionAfterProjectApproval(
      tx as never,
      "up-1",
      "path-1",
      { id: "pp-1", nodeId: "n1", isProgressionRequirement: true },
    );

    expect(result.completedNode).toEqual({
      id: "np-1",
      nodeId: "n1",
      nodeTitle: "React",
      order: 1,
    });
    expect(result.unlockedNextNodeId).toBeNull();
    expect(result.isPathCompleted).toBe(true);
  });
});
