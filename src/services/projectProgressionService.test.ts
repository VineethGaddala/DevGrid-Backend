import { describe, expect, it } from "vitest";
import { UserProjectStatus } from "../generated/prisma/client";
import {
  canNodeAdvancePastProjects,
  evaluateProjectUnlocked,
  isPathProgressionComplete,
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
});
