import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  prismaMock,
  syncNodeProgressMock,
  syncProjectProgressMock,
  loadOrSyncUserPathProgressMock,
  verifyRepoMock,
  advanceProgressionMock,
  createNotificationMock,
  getPeerContextByUserPathIdMock,
  recordProgressPeerEffectsMock,
  broadcastToRoleMock,
  broadcastToUserMock,
  syncSharedPathNodesMock,
  enqueueProjectAiReviewMock,
  enqueueProjectAuthenticityCheckMock,
} = vi.hoisted(() => ({
  prismaMock: {
    $transaction: vi.fn(),
    user: { findUnique: vi.fn() },
    userPath: { findFirst: vi.fn() },
    path: { findUnique: vi.fn() },
    project: { findMany: vi.fn(), count: vi.fn() },
    projectSubmission: { findMany: vi.fn(), count: vi.fn() },
    userNodeProgress: { count: vi.fn() },
  },
  syncNodeProgressMock: vi.fn(),
  syncProjectProgressMock: vi.fn(),
  loadOrSyncUserPathProgressMock: vi.fn(),
  verifyRepoMock: vi.fn(),
  advanceProgressionMock: vi.fn(),
  createNotificationMock: vi.fn(),
  getPeerContextByUserPathIdMock: vi.fn(),
  recordProgressPeerEffectsMock: vi.fn(),
  broadcastToRoleMock: vi.fn(),
  broadcastToUserMock: vi.fn(),
  syncSharedPathNodesMock: vi.fn(),
  enqueueProjectAiReviewMock: vi.fn(),
  enqueueProjectAuthenticityCheckMock: vi.fn(),
}));

vi.mock("../lib/prisma", () => ({
  prisma: prismaMock,
}));

vi.mock("../services/nodeProgressService", () => ({
  syncNodeProgress: syncNodeProgressMock,
}));

vi.mock("../services/projectProgressionService", () => ({
  syncProjectProgress: syncProjectProgressMock,
  loadOrSyncUserPathProgress: loadOrSyncUserPathProgressMock,
  advanceProgressionAfterProjectApproval: advanceProgressionMock,
}));

vi.mock("../services/githubRepoService", () => ({
  GitHubRepoValidationError: class extends Error {
    status = 422;
    code = "INVALID_GITHUB_REPO";
    details = {};
  },
  parsePublicGitHubRepoUrl: (rawUrl: string) => {
    const parsed = new URL(rawUrl.trim());
    const [owner, repo] = parsed.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
    return {
      owner: owner!,
      repo: repo!,
      canonicalUrl: `https://github.com/${owner}/${repo}`,
    };
  },
  verifyAndFetchGitHubRepoSnapshot: verifyRepoMock,
}));

vi.mock("../services/notificationService", () => ({
  createNotificationWithOutbox: createNotificationMock,
}));

vi.mock("../services/aiCodeReview/projectAiReviewService", () => ({
  enqueueProjectAiReview: enqueueProjectAiReviewMock,
}));

vi.mock("../services/repoAuthenticity/projectAuthenticityService", () => ({
  enqueueProjectAuthenticityCheck: enqueueProjectAuthenticityCheckMock,
}));

vi.mock("../services/peerService", () => ({
  PeerUnavailableError: class extends Error {},
  getPeerContextByUserPathId: getPeerContextByUserPathIdMock,
  recordProgressPeerEffects: recordProgressPeerEffectsMock,
}));

vi.mock("../services/sseHub", () => ({
  broadcastToRole: broadcastToRoleMock,
  broadcastToUser: broadcastToUserMock,
}));

vi.mock("../services/learningNodeService", () => {
  class LearningNodeValidationError extends Error {}
  return {
    LearningNodeValidationError,
    normalizeLearningNodes: (input: unknown) => {
      if (Array.isArray(input) && input.length > 0 && (input[0] as { nodeType?: string })?.nodeType === "PROJECT") {
        throw new LearningNodeValidationError("A project node cannot be the first node in a learning path.");
      }
      return input;
    },
  };
});

vi.mock("../services/pathNodeLibraryService", () => ({
  pathNodesInclude: {},
  SharedNodeError: class extends Error {},
  syncSharedPathNodes: syncSharedPathNodesMock,
  toLearningNodes: (pathNodes: Array<{ order: number; node: { id: string; nodeType?: string } }>) =>
    pathNodes.map((link) => ({ id: link.node.id, order: link.order, nodeType: link.node.nodeType ?? "LESSON" })),
  getPathNodes: vi.fn(),
}));

import { updatePath } from "./admin/pathAdminController";
import {
  createProject,
  getProjectById,
  listProjects,
  listProjectSubmissions,
  retryProjectSubmissionAiReview,
  retryProjectSubmissionAuthenticity,
  reviewProjectSubmission,
} from "./admin/projectAdminController";
import { getProjectDetail, submitProject } from "./projectController";
import { adminAuth } from "../middlewares/adminAuthMiddleware";
import { verifyAccessToken } from "../middlewares/authMiddleware";
import { buildDefaultPathProjectLinks } from "../scripts/seedProjects";

const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";
const UUID_3 = "33333333-3333-4333-8333-333333333333";
const UUID_4 = "44444444-4444-4444-8444-444444444444";

const createMockResponse = () => {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      res.body = payload;
      return res;
    },
    send() {
      return res;
    },
  };
  return res as unknown as Response & { statusCode: number; body: Record<string, unknown> };
};

describe("critical and medium severity fixes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.user.findUnique.mockResolvedValue({
      githubId: "999",
      githubLogin: "octocat",
      githubAvatarUrl: null,
    });
  });

  it("reviewProjectSubmission resolves peer context from submission.userPathId and broadcasts to that role", async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: "prog-1" }]),
      projectSubmission: {
        findUnique: vi.fn().mockResolvedValue({
          id: UUID_1,
          userId: "student-1",
          userPathId: "up-mern",
          progressId: "prog-1",
          status: "SUBMITTED",
          progress: { id: "prog-1", latestSubmissionId: UUID_1, status: "SUBMITTED" },
          nodeId: "node-react-proj",
          project: { id: UUID_2, title: "MERN Project" },
          userPath: {
            path: { id: UUID_4, roleId: "role-mern" },
            nodes: [
              { status: "COMPLETED", isProgressionRequirement: true },
              { status: "ACTIVE", isProgressionRequirement: true },
              { status: "LOCKED", isProgressionRequirement: true },
            ],
          },
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: UUID_1, status: "APPROVED" }),
      },
      userProjectProgress: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    prismaMock.$transaction.mockImplementation(async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
    );
    advanceProgressionMock.mockResolvedValue({
      completedNode: {
        id: "np-1",
        nodeId: "node-react-proj",
        nodeTitle: "MERN Project",
        order: 2,
        isProgressionRequirement: true,
      },
      unlockedNextNodeId: "node-node",
      isPathCompleted: false,
    });
    getPeerContextByUserPathIdMock.mockResolvedValue({
      activePath: { userId: "student-1", pathId: UUID_4, path: { title: "MERN" } },
      role: { id: "role-mern", title: "MERN Developer" },
    });
    recordProgressPeerEffectsMock.mockResolvedValue({
      activity: { id: "act-1" },
      peerNotifications: [{ userId: "peer-1", notificationId: "notif-peer-1" }],
    });
    createNotificationMock.mockResolvedValue({ id: "notif-student-1" });

    const req = {
      user: { sub: "admin-1" },
      params: { submissionId: UUID_1 },
      body: { status: "APPROVED", decisionNote: "Great work" },
    } as unknown as Request;
    const res = createMockResponse();

    await reviewProjectSubmission(req, res);

    expect(res.statusCode).toBe(200);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(createNotificationMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        targetUrl: `/path/projects/${UUID_2}`,
      }),
    );
    expect(getPeerContextByUserPathIdMock).toHaveBeenCalledWith(tx, "up-mern");
    expect(recordProgressPeerEffectsMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ role: { id: "role-mern", title: "MERN Developer" } }),
      "np-1",
      "MERN Project",
      1,
      3,
    );
    expect(broadcastToRoleMock).toHaveBeenCalledWith("role-mern", "feed.created", { activityId: "act-1" });
  });

  it("reviewProjectSubmission rejects stale or already-approved submissions atomically inside the transaction", async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: "prog-1" }]),
      projectSubmission: {
        findUnique: vi.fn().mockResolvedValue({
          id: UUID_1,
          userId: "student-1",
          userPathId: "up-1",
          progressId: "prog-1",
          status: "SUBMITTED",
          progress: { id: "prog-1", latestSubmissionId: UUID_2, status: "RESUBMITTED" },
          nodeId: UUID_4,
          project: { id: UUID_3, title: "Project" },
          userPath: { path: { id: "path-1", roleId: "role-1" }, nodes: [] },
        }),
      },
    };
    prismaMock.$transaction.mockImplementation(async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
    );

    const req = {
      user: { sub: "admin-1" },
      params: { submissionId: UUID_1 },
      body: { status: "APPROVED" },
    } as unknown as Request;
    const res = createMockResponse();

    await reviewProjectSubmission(req, res);

    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe("STALE_SUBMISSION");
    expect(advanceProgressionMock).not.toHaveBeenCalled();
  });

  it("submitProject locks progress row and returns 409 when racing with approval or concurrent submission", async () => {
    prismaMock.userPath.findFirst.mockResolvedValue({
      id: "up-1",
      path: { id: UUID_1, title: "MERN", pathNodes: [] },
    });
    loadOrSyncUserPathProgressMock.mockResolvedValue({
      items: [
        {
          nodeId: UUID_2,
          progressId: "prog-1",
          status: "NOT_SUBMITTED",
          latestSubmission: null,
          project: { id: UUID_3 },
        },
      ],
    });
    verifyRepoMock.mockResolvedValue({
      canonicalUrl: "https://github.com/octocat/repo",
      owner: "octocat",
      repo: "repo",
      branchName: "main",
      commitSha: "a".repeat(40),
      verificationStatus: "VERIFIED",
      metadata: {},
    });

    const txApproved = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: "prog-1" }]),
      userProjectProgress: {
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: "prog-1",
          status: "APPROVED",
          submissions: [{ version: 1, submittedAt: new Date(Date.now() - 120_000) }],
        }),
      },
    };
    prismaMock.$transaction.mockImplementationOnce(async (cb: (client: typeof txApproved) => Promise<unknown>) =>
      cb(txApproved),
    );

    const req = {
      user: { sub: "student-1" },
      params: { projectId: UUID_3 },
      body: { repositoryUrl: "https://github.com/octocat/repo" },
    } as unknown as Request;
    const res = createMockResponse();

    await submitProject(req, res);
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe("PROJECT_ALREADY_APPROVED");
    expect(txApproved.$queryRaw).toHaveBeenCalledTimes(1);

    prismaMock.$transaction.mockRejectedValueOnce({ code: "P2002" });
    const resConflict = createMockResponse();
    await submitProject(req, resConflict);
    expect(resConflict.statusCode).toBe(409);
    expect(resConflict.body.code).toBe("SUBMISSION_CONFLICT");
  });

  it("submitProject enforces cooldown and max submission limits before calling GitHub", async () => {
    prismaMock.userPath.findFirst.mockResolvedValue({
      id: "up-1",
      path: { id: UUID_1, title: "MERN", pathNodes: [] },
    });
    loadOrSyncUserPathProgressMock.mockResolvedValueOnce({
      items: [
        {
          nodeId: UUID_2,
          progressId: "prog-1",
          status: "SUBMITTED",
          latestSubmission: { version: 1, submittedAt: new Date() },
          project: { id: UUID_3 },
        },
      ],
    });

    const rateRes = createMockResponse();
    await submitProject(
      {
        user: { sub: "student-1" },
        params: { projectId: UUID_3 },
        body: { repositoryUrl: "https://github.com/octocat/repo" },
      } as unknown as Request,
      rateRes,
    );
    expect(rateRes.statusCode).toBe(429);
    expect(rateRes.body.code).toBe("SUBMISSION_RATE_LIMITED");
    expect(verifyRepoMock).not.toHaveBeenCalled();

    loadOrSyncUserPathProgressMock.mockResolvedValueOnce({
      items: [
        {
          nodeId: UUID_2,
          progressId: "prog-1",
          status: "CHANGES_REQUESTED",
          latestSubmission: { version: 20, submittedAt: new Date(0) },
          project: { id: UUID_3 },
        },
      ],
    });

    const capRes = createMockResponse();
    await submitProject(
      {
        user: { sub: "student-1" },
        params: { projectId: UUID_3 },
        body: { repositoryUrl: "https://github.com/octocat/repo" },
      } as unknown as Request,
      capRes,
    );
    expect(capRes.statusCode).toBe(429);
    expect(capRes.body.code).toBe("SUBMISSION_LIMIT_REACHED");
    expect(verifyRepoMock).not.toHaveBeenCalled();
  });

  it("returns 400 for invalid UUID path and query parameters without hitting Prisma", async () => {
    const detailRes = createMockResponse();
    await getProjectDetail(
      { user: { sub: "u1" }, params: { projectId: "not-a-uuid" } } as unknown as Request,
      detailRes,
    );
    expect(detailRes.statusCode).toBe(400);
    expect(detailRes.body.code).toBe("INVALID_PROJECT_ID");

    const adminDetailRes = createMockResponse();
    await getProjectById({ params: { id: "bad-id" } } as unknown as Request, adminDetailRes);
    expect(adminDetailRes.statusCode).toBe(400);
    expect(adminDetailRes.body.code).toBe("INVALID_PROJECT_ID");

    const reviewRes = createMockResponse();
    await reviewProjectSubmission(
      { user: { sub: "a1" }, params: { submissionId: "bad-id" }, body: { status: "APPROVED" } } as unknown as Request,
      reviewRes,
    );
    expect(reviewRes.statusCode).toBe(400);
    expect(reviewRes.body.code).toBe("INVALID_SUBMISSION_ID");
  });

  it("paginates admin projects and project submissions lists", async () => {
    prismaMock.project.count.mockResolvedValue(25);
    prismaMock.project.findMany.mockResolvedValue([]);
    const projRes = createMockResponse();
    await listProjects({ query: { page: "2", limit: "10" } } as unknown as Request, projRes);
    expect(projRes.statusCode).toBe(200);
    expect(projRes.body).toEqual({
      items: [],
      pagination: { page: 2, limit: 10, total: 25, totalPages: 3 },
    });

    prismaMock.projectSubmission.count.mockResolvedValue(120);
    prismaMock.projectSubmission.findMany.mockResolvedValue([]);
    const subRes = createMockResponse();
    await listProjectSubmissions({ query: { page: "3", limit: "50" } } as unknown as Request, subRes);
    expect(subRes.statusCode).toBe(200);
    expect(subRes.body).toEqual({
      items: [],
      pagination: { page: 3, limit: 50, total: 120, totalPages: 3 },
    });
  });

  it("updatePath blocks removing a project node that already has student submissions", async () => {
    prismaMock.path.findUnique.mockResolvedValue({
      id: UUID_1,
      roleId: "role-1",
      pathNodes: [
        { order: 1, node: { id: UUID_2, nodeType: "LESSON" } },
        { order: 2, node: { id: UUID_3, nodeType: "PROJECT" } },
      ],
    });
    const tx = {
      userNodeProgress: { count: vi.fn().mockResolvedValue(0) },
      projectSubmission: { count: vi.fn().mockResolvedValue(2) },
    };
    prismaMock.$transaction.mockImplementation(async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
    );

    const req = {
      params: { id: UUID_1 },
      body: { technologiesJson: [{ id: UUID_2, order: 1, nodeType: "LESSON" }] },
    } as unknown as Request;
    const res = createMockResponse();

    await updatePath(req, res);

    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe("PATH_PROJECT_HAS_SUBMISSIONS");
    expect(syncSharedPathNodesMock).not.toHaveBeenCalled();
  });

  it("updatePath allows removing lesson nodes when forceRemoveNodes is true and promotes next locked node", async () => {
    prismaMock.path.findUnique
      .mockResolvedValueOnce({
        id: UUID_1,
        roleId: "role-1",
        pathNodes: [
          { order: 1, nodeId: UUID_2, node: { id: UUID_2, nodeType: "LESSON" } },
          { order: 2, nodeId: UUID_3, node: { id: UUID_3, nodeType: "LESSON" } },
        ],
      })
      .mockResolvedValueOnce({
        id: UUID_1,
        roleId: "role-1",
        role: { id: "role-1", title: "Role" },
        pathNodes: [{ order: 1, node: { id: UUID_3, nodeType: "LESSON" } }],
      });

    const userNodeProgressUpdate = vi.fn().mockResolvedValue({});
    const userNodeProgressUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const tx = {
      userProjectProgress: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      userNodeProgress: {
        count: vi.fn(),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        updateMany: userNodeProgressUpdateMany,
        findMany: vi.fn().mockResolvedValue([{ id: "unp-2", nodeId: UUID_3, status: "LOCKED" }]),
        update: userNodeProgressUpdate,
      },
      projectSubmission: { count: vi.fn().mockResolvedValue(0) },
      path: { update: vi.fn().mockResolvedValue({}) },
      userPath: { findMany: vi.fn().mockResolvedValue([{ id: "up-1" }]) },
    };
    prismaMock.$transaction.mockImplementation(async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
    );

    const req = {
      params: { id: UUID_1 },
      body: {
        forceRemoveNodes: true,
        technologiesJson: [{ id: UUID_3, order: 1, nodeType: "LESSON", title: "Kept Node" }],
      },
    } as unknown as Request;
    const res = createMockResponse();

    await updatePath(req, res);

    expect(res.statusCode).toBe(200);
    expect(tx.userNodeProgress.count).not.toHaveBeenCalled();
    expect(tx.userNodeProgress.deleteMany).toHaveBeenCalledWith({
      where: { userPath: { pathId: UUID_1 }, nodeId: { in: [UUID_2] } },
    });
    expect(syncSharedPathNodesMock).toHaveBeenCalledTimes(1);
    expect(userNodeProgressUpdate).toHaveBeenCalledWith({
      where: { id: "unp-2" },
      data: { status: "ACTIVE" },
    });
  });

  it("updatePath rejects placing a project node at position 1", async () => {
    prismaMock.path.findUnique.mockResolvedValue({
      id: UUID_1,
      roleId: "role-1",
      pathNodes: [{ order: 1, node: { id: UUID_2, nodeType: "LESSON" } }],
    });

    const req = {
      params: { id: UUID_1 },
      body: {
        technologiesJson: [
          { nodeType: "PROJECT", projectId: UUID_3, order: 1 },
          { id: UUID_2, nodeType: "LESSON", order: 2 },
        ],
      },
    } as unknown as Request;
    const res = createMockResponse();

    await updatePath(req, res);

    expect(res.statusCode).toBe(422);
    expect(res.body.code).toBe("INVALID_LEARNING_NODES");
    expect(syncSharedPathNodesMock).not.toHaveBeenCalled();
  });

  it("seedProjects attaches stack-specific ecommerce and task-manager projects for MERN, Java, and Python Full Stack", () => {
    const reactNode = { id: "n-react", title: "React.js", technologies: ["React"] };
    const nodeBackend = { id: "n-node", title: "Node & Express", technologies: ["Node.js", "Express"] };
    const javaBackend = { id: "n-java", title: "Spring Boot", technologies: ["Java", "Spring Boot"] };
    const pythonBackend = { id: "n-py", title: "Django", technologies: ["Python", "Django"] };

    const mernLinks = buildDefaultPathProjectLinks({
      id: "p-mern",
      title: "MERN Full Stack",
      role: { title: "Full Stack Developer" },
      pathNodes: [{ node: reactNode }, { node: nodeBackend }],
    });
    expect(mernLinks.map((l) => l.slug)).toEqual([
      "pilot-react-portfolio",
      "fs0-general-ecommerce",
      "pilot-mern-task-manager",
      "fs1-individual-real-product",
    ]);

    const javaLinks = buildDefaultPathProjectLinks({
      id: "p-java",
      title: "Java Full Stack",
      role: { title: "Full Stack Developer" },
      pathNodes: [{ node: reactNode }, { node: javaBackend }],
    });
    expect(javaLinks.map((l) => l.slug)).toEqual([
      "pilot-react-portfolio",
      "fs0-java-ecommerce",
      "pilot-java-task-manager",
      "fs1-individual-real-product",
    ]);

    const pythonLinks = buildDefaultPathProjectLinks({
      id: "p-py",
      title: "Python Full Stack",
      role: { title: "Full Stack Developer" },
      pathNodes: [{ node: pythonBackend }],
    });
    expect(pythonLinks.map((l) => l.slug)).toEqual([
      "fs0-python-ecommerce",
      "pilot-python-task-manager",
      "fs1-individual-real-product",
    ]);
  });

  it("enforces 401/403 auth boundaries and 403/422 controller validation paths", async () => {
    const next = vi.fn();
    const unauthRes = createMockResponse();
    verifyAccessToken({ headers: {} } as unknown as Request, unauthRes, next);
    expect(unauthRes.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();

    const forbiddenRes = createMockResponse();
    adminAuth({ user: { sub: "s1", role: "STUDENT" } } as unknown as Request, forbiddenRes, next);
    expect(forbiddenRes.statusCode).toBe(403);
    expect(forbiddenRes.body.code).toBe("ADMIN_REQUIRED");
    expect(next).not.toHaveBeenCalled();

    adminAuth({ user: { sub: "a1", role: "ADMIN" } } as unknown as Request, createMockResponse(), next);
    expect(next).toHaveBeenCalledTimes(1);

    const submitNoAuth = createMockResponse();
    await submitProject({ params: { projectId: UUID_1 }, body: {} } as unknown as Request, submitNoAuth);
    expect(submitNoAuth.statusCode).toBe(401);

    prismaMock.userPath.findFirst.mockResolvedValue({
      id: "up-1",
      path: { id: UUID_1, title: "MERN", pathNodes: [] },
    });
    loadOrSyncUserPathProgressMock.mockResolvedValue({
      items: [
        {
          nodeId: UUID_2,
          progressId: "prog-1",
          status: "LOCKED",
          latestSubmission: null,
          project: { id: UUID_3 },
        },
      ],
    });
    const submitLocked = createMockResponse();
    await submitProject(
      { user: { sub: "student-1" }, params: { projectId: UUID_3 }, body: {} } as unknown as Request,
      submitLocked,
    );
    expect(submitLocked.statusCode).toBe(403);
    expect(submitLocked.body.code).toBe("PROJECT_LOCKED");

    const createNoAuth = createMockResponse();
    await createProject({ body: {} } as unknown as Request, createNoAuth);
    expect(createNoAuth.statusCode).toBe(401);

    const createInvalid = createMockResponse();
    await createProject({ user: { sub: "a1" }, body: {} } as unknown as Request, createInvalid);
    expect(createInvalid.statusCode).toBe(422);

    const changesWithoutNote = createMockResponse();
    await reviewProjectSubmission(
      { user: { sub: "a1" }, params: { submissionId: UUID_1 }, body: { status: "CHANGES_REQUESTED" } } as unknown as Request,
      changesWithoutNote,
    );
    expect(changesWithoutNote.statusCode).toBe(422);
    expect(changesWithoutNote.body.code).toBe("FEEDBACK_REQUIRED");
  });

  it("reviewProjectSubmission preserves prior decisionNote when moving to UNDER_REVIEW without a new note", async () => {
    let capturedDecisionNote: string | null | undefined;
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: "prog-1" }]),
      projectSubmission: {
        findUnique: vi.fn().mockResolvedValue({
          id: UUID_1,
          userId: "student-1",
          userPathId: "up-1",
          progressId: "prog-1",
          status: "RESUBMITTED",
          decisionNote: "Please add unit tests for auth",
          progress: { id: "prog-1", latestSubmissionId: UUID_1, status: "RESUBMITTED" },
          nodeId: UUID_3,
          project: { id: UUID_2, title: "MERN Project" },
          userPath: { path: { id: UUID_4, roleId: "role-1" }, nodes: [] },
        }),
        updateMany: vi.fn().mockImplementation(async (args: { data: { decisionNote: string | null } }) => {
          capturedDecisionNote = args.data.decisionNote;
          return { count: 1 };
        }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: UUID_1,
          status: "UNDER_REVIEW",
          decisionNote: "Please add unit tests for auth",
        }),
      },
      userProjectProgress: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    prismaMock.$transaction.mockImplementation(async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
    );

    const res = createMockResponse();
    await reviewProjectSubmission(
      {
        user: { sub: "admin-1" },
        params: { submissionId: UUID_1 },
        body: { status: "UNDER_REVIEW" },
      } as unknown as Request,
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(capturedDecisionNote).toBe("Please add unit tests for auth");
  });

  it("submitProject queues AI review only when isAiReviewPilot=true and Git verification is VERIFIED", async () => {
    const sha = "f".repeat(40);
    prismaMock.userPath.findFirst.mockResolvedValue({
      id: "up-1",
      path: { id: UUID_1, title: "MERN", pathNodes: [] },
    });

    const runSubmitCase = async (isAiReviewPilot: boolean, verificationStatus: "VERIFIED" | "UNVERIFIED_UNAVAILABLE", commitSha: string | null) => {
      loadOrSyncUserPathProgressMock.mockResolvedValueOnce({
        items: [
          {
            nodeId: UUID_2,
            progressId: "prog-1",
            status: "NOT_SUBMITTED",
            latestSubmission: null,
            project: { id: UUID_3, isAiReviewPilot },
          },
        ],
      });
      verifyRepoMock.mockResolvedValueOnce({
        canonicalUrl: "https://github.com/octocat/repo",
        owner: "octocat",
        repo: "repo",
        branchName: verificationStatus === "VERIFIED" ? "main" : null,
        commitSha,
        verificationStatus,
        metadata: {},
      });

      let createdData: Record<string, unknown> | undefined;
      const tx = {
        $queryRaw: vi.fn().mockResolvedValue([{ id: "prog-1" }]),
        userProjectProgress: {
          findUniqueOrThrow: vi.fn().mockResolvedValue({ id: "prog-1", status: "NOT_SUBMITTED", submissions: [] }),
          update: vi.fn().mockResolvedValue({ id: "prog-1" }),
        },
        projectSubmission: {
          create: vi.fn().mockImplementation(async (args: { data: Record<string, unknown> }) => {
            createdData = args.data;
            return {
              id: UUID_4,
              version: 1,
              repositoryUrl: "https://github.com/octocat/repo",
              status: "SUBMITTED",
            };
          }),
        },
      };
      prismaMock.$transaction.mockImplementationOnce(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx));

      const res = createMockResponse();
      await submitProject(
        {
          user: { sub: "student-1" },
          params: { projectId: UUID_3 },
          body: { repositoryUrl: "https://github.com/octocat/repo" },
        } as unknown as Request,
        res,
      );
      return { res, createdData };
    };

    const queuedCase = await runSubmitCase(true, "VERIFIED", sha);
    expect(queuedCase.res.statusCode).toBe(201);
    expect(queuedCase.createdData?.aiReviewStatus).toBe("QUEUED");
    expect((queuedCase.res.body.submission as Record<string, unknown>).aiReviewStatus).toBeUndefined();
    expect(enqueueProjectAiReviewMock).toHaveBeenCalledTimes(1);

    enqueueProjectAiReviewMock.mockClear();
    const unverifiedCase = await runSubmitCase(true, "UNVERIFIED_UNAVAILABLE", null);
    expect(unverifiedCase.res.statusCode).toBe(201);
    expect(unverifiedCase.createdData?.aiReviewStatus).toBe("SKIPPED_UNVERIFIED");
    expect(enqueueProjectAiReviewMock).not.toHaveBeenCalled();

    const nonPilotCase = await runSubmitCase(false, "VERIFIED", sha);
    expect(nonPilotCase.res.statusCode).toBe(201);
    expect(nonPilotCase.createdData?.aiReviewStatus).toBe("NOT_REQUIRED");
    expect(enqueueProjectAiReviewMock).not.toHaveBeenCalled();
  });

  it("listProjectSubmissions validates aiReviewStatus filter and retryProjectSubmissionAiReview enforces guards", async () => {
    const badFilterRes = createMockResponse();
    await listProjectSubmissions({ query: { aiReviewStatus: "BOGUS" } } as unknown as Request, badFilterRes);
    expect(badFilterRes.statusCode).toBe(422);
    expect(badFilterRes.body.code).toBe("INVALID_AI_REVIEW_STATUS");

    const txUnverified = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: "prog-1" }]),
      projectSubmission: {
        findUnique: vi.fn().mockResolvedValue({
          id: UUID_1,
          projectId: UUID_2,
          status: "SUBMITTED",
          repoVerificationStatus: "UNVERIFIED_UNAVAILABLE",
          commitSha: null,
          aiReviewStatus: "SKIPPED_UNVERIFIED",
          progress: { latestSubmissionId: UUID_1, status: "SUBMITTED" },
          project: { id: UUID_2, isAiReviewPilot: true },
        }),
      },
    };
    prismaMock.$transaction.mockImplementationOnce(async (cb: (client: typeof txUnverified) => Promise<unknown>) => cb(txUnverified));
    const unverifiedRes = createMockResponse();
    await retryProjectSubmissionAiReview(
      { user: { sub: "admin-1" }, params: { submissionId: UUID_1 } } as unknown as Request,
      unverifiedRes,
    );
    expect(unverifiedRes.statusCode).toBe(422);
    expect(unverifiedRes.body.code).toBe("GIT_VERIFICATION_REQUIRED");

    const sha = "a".repeat(40);
    const txValid = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: "prog-1" }]),
      projectSubmission: {
        findUnique: vi.fn().mockResolvedValue({
          id: UUID_1,
          projectId: UUID_2,
          status: "SUBMITTED",
          repoVerificationStatus: "VERIFIED",
          commitSha: sha,
          aiReviewStatus: "FAILED",
          progress: { latestSubmissionId: UUID_1, status: "SUBMITTED" },
          project: { id: UUID_2, isAiReviewPilot: true },
        }),
        update: vi.fn().mockResolvedValue({ id: UUID_1, aiReviewStatus: "QUEUED" }),
      },
    };
    prismaMock.$transaction.mockImplementationOnce(async (cb: (client: typeof txValid) => Promise<unknown>) => cb(txValid));
    const validRes = createMockResponse();
    await retryProjectSubmissionAiReview(
      { user: { sub: "admin-1" }, params: { submissionId: UUID_1 } } as unknown as Request,
      validRes,
    );
    expect(validRes.statusCode).toBe(202);
    expect(validRes.body).toEqual({ submissionId: UUID_1, aiReviewStatus: "QUEUED" });
    expect(enqueueProjectAiReviewMock).toHaveBeenCalledWith(txValid, {
      submissionId: UUID_1,
      projectId: UUID_2,
      commitSha: sha,
    });
  });

  it("submitProject blocks unlinked GitHub accounts and repoOwner mismatches", async () => {
    prismaMock.userPath.findFirst.mockResolvedValue({
      id: "up-1",
      path: { id: UUID_1, title: "MERN", pathNodes: [] },
    });
    loadOrSyncUserPathProgressMock.mockResolvedValue({
      items: [
        {
          nodeId: UUID_2,
          progressId: "prog-1",
          status: "NOT_SUBMITTED",
          latestSubmission: null,
          project: { id: UUID_3, isAiReviewPilot: false },
        },
      ],
    });

    prismaMock.user.findUnique.mockResolvedValueOnce({
      githubId: null,
      githubLogin: null,
    });
    const unlinkedRes = createMockResponse();
    await submitProject(
      {
        user: { sub: "student-1" },
        params: { projectId: UUID_3 },
        body: { repositoryUrl: "https://github.com/octocat/repo" },
      } as unknown as Request,
      unlinkedRes,
    );
    expect(unlinkedRes.statusCode).toBe(422);
    expect(unlinkedRes.body.code).toBe("GITHUB_ACCOUNT_REQUIRED");
    expect(verifyRepoMock).not.toHaveBeenCalled();

    prismaMock.user.findUnique.mockResolvedValueOnce({
      githubId: "999",
      githubLogin: "alice-dev",
    });
    const mismatchRes = createMockResponse();
    await submitProject(
      {
        user: { sub: "student-1" },
        params: { projectId: UUID_3 },
        body: { repositoryUrl: "https://github.com/someone-else/repo" },
      } as unknown as Request,
      mismatchRes,
    );
    expect(mismatchRes.statusCode).toBe(422);
    expect(mismatchRes.body.code).toBe("REPO_OWNER_MISMATCH");
    expect(verifyRepoMock).not.toHaveBeenCalled();
  });

  it("retryProjectSubmissionAuthenticity validates state and queues authenticity check", async () => {
    const badFilterRes = createMockResponse();
    await listProjectSubmissions(
      { query: { authenticityRiskLevel: "EXTREME" } } as unknown as Request,
      badFilterRes,
    );
    expect(badFilterRes.statusCode).toBe(422);
    expect(badFilterRes.body.code).toBe("INVALID_AUTHENTICITY_RISK_LEVEL");

    const sha = "d".repeat(40);
    const txValid = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: "prog-1" }]),
      projectSubmission: {
        findUnique: vi.fn().mockResolvedValue({
          id: UUID_1,
          projectId: UUID_2,
          status: "SUBMITTED",
          repoVerificationStatus: "VERIFIED",
          commitSha: sha,
          authenticityStatus: "COMPLETED",
          progress: { latestSubmissionId: UUID_1, status: "SUBMITTED" },
        }),
        update: vi.fn().mockResolvedValue({ id: UUID_1, authenticityStatus: "QUEUED" }),
      },
    };
    prismaMock.$transaction.mockImplementationOnce(async (cb: (client: typeof txValid) => Promise<unknown>) => cb(txValid));
    const validRes = createMockResponse();
    await retryProjectSubmissionAuthenticity(
      { user: { sub: "admin-1" }, params: { submissionId: UUID_1 } } as unknown as Request,
      validRes,
    );
    expect(validRes.statusCode).toBe(202);
    expect(validRes.body).toEqual({ submissionId: UUID_1, authenticityStatus: "QUEUED" });
    expect(enqueueProjectAuthenticityCheckMock).toHaveBeenCalledWith(txValid, {
      submissionId: UUID_1,
      projectId: UUID_2,
      commitSha: sha,
    });
  });

  it("submitProject blocks snapshot ownerId mismatch and concurrent GitHub OAuth disconnect inside transaction", async () => {
    prismaMock.userPath.findFirst.mockResolvedValue({
      id: "up-1",
      path: { id: UUID_1, title: "MERN", pathNodes: [] },
    });
    loadOrSyncUserPathProgressMock.mockResolvedValue({
      items: [
        {
          nodeId: UUID_2,
          progressId: "prog-1",
          status: "NOT_SUBMITTED",
          latestSubmission: null,
          project: { id: UUID_3, isAiReviewPilot: false },
        },
      ],
    });

    prismaMock.user.findUnique.mockResolvedValueOnce({
      githubId: "999",
      githubLogin: "alice-dev",
    });
    verifyRepoMock.mockResolvedValueOnce({
      canonicalUrl: "https://github.com/alice-dev/repo",
      owner: "alice-dev",
      repo: "repo",
      branchName: "main",
      commitSha: "b".repeat(40),
      verificationStatus: "VERIFIED",
      metadata: { ownerId: "111" },
    });

    const ownerIdMismatchRes = createMockResponse();
    await submitProject(
      {
        user: { sub: "student-1" },
        params: { projectId: UUID_3 },
        body: { repositoryUrl: "https://github.com/alice-dev/repo" },
      } as unknown as Request,
      ownerIdMismatchRes,
    );
    expect(ownerIdMismatchRes.statusCode).toBe(422);
    expect(ownerIdMismatchRes.body.code).toBe("REPO_OWNER_MISMATCH");

    prismaMock.user.findUnique.mockResolvedValueOnce({
      githubId: "999",
      githubLogin: "alice-dev",
    });
    verifyRepoMock.mockResolvedValueOnce({
      canonicalUrl: "https://github.com/alice-dev/repo",
      owner: "alice-dev",
      repo: "repo",
      branchName: "main",
      commitSha: "b".repeat(40),
      verificationStatus: "VERIFIED",
      metadata: { ownerId: "999" },
    });
    const txDisconnected = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: "prog-1" }]),
      user: {
        findUnique: vi.fn().mockResolvedValue({ githubId: null, githubLogin: null }),
      },
      userProjectProgress: {
        findUniqueOrThrow: vi.fn(),
        update: vi.fn(),
      },
      projectSubmission: {
        create: vi.fn(),
      },
    };
    prismaMock.$transaction.mockImplementationOnce(async (cb: (client: typeof txDisconnected) => Promise<unknown>) =>
      cb(txDisconnected),
    );

    const txDisconnectRes = createMockResponse();
    await submitProject(
      {
        user: { sub: "student-1" },
        params: { projectId: UUID_3 },
        body: { repositoryUrl: "https://github.com/alice-dev/repo" },
      } as unknown as Request,
      txDisconnectRes,
    );
    expect(txDisconnectRes.statusCode).toBe(422);
    expect(txDisconnectRes.body.code).toBe("GITHUB_ACCOUNT_REQUIRED");
    expect(txDisconnected.projectSubmission.create).not.toHaveBeenCalled();
  });
});
