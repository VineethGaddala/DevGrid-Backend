import { expect, it } from "vitest";
import {
  calculateProgress,
  classifyRoleUsers,
  getPeerContextByUserPathId,
  PeerUnavailableError,
  rankLeaderboardRows,
  recordProgressPeerEffects,
} from "./peerService";
import type { RolePeerUser } from "../types/peer";

const profile = (firstName: string) => ({
  username: null,
  firstName,
  lastName: null,
  avatarUrl: null,
});

it("calculateProgress normalizes completed required milestones and ignores optional projects", () => {
  expect(
    calculateProgress([
      { status: "COMPLETED", isProgressionRequirement: true },
      { status: "ACTIVE", isProgressionRequirement: true },
      { status: "COMPLETED", isProgressionRequirement: true },
      { status: "LOCKED", isProgressionRequirement: true },
      { status: "LOCKED", isProgressionRequirement: false },
    ]),
  ).toEqual({ completed: 2, total: 4, percentage: 50 });
  expect(
    calculateProgress([
      { status: "COMPLETED", isProgressionRequirement: true },
      { status: "ACTIVE", isProgressionRequirement: false },
    ]),
  ).toEqual({ completed: 1, total: 1, percentage: 100 });
  expect(calculateProgress([])).toEqual({ completed: 0, total: 0, percentage: 0 });
});

it("rankLeaderboardRows assigns dense ranks for tied progress", () => {
  const ranked = rankLeaderboardRows([
    { id: "one", displayName: "Arun", percentage: 75 },
    { id: "two", displayName: "Bina", percentage: 100 },
    { id: "three", displayName: "Chitra", percentage: 75 },
    { id: "four", displayName: "Dev", percentage: 50 },
  ]);

  expect(ranked.map(({ id, rank }) => ({ id, rank }))).toEqual([
    { id: "two", rank: 1 },
    { id: "one", rank: 2 },
    { id: "three", rank: 2 },
    { id: "four", rank: 3 },
  ]);
});

it("classifyRoleUsers permanently moves users with a completed role path to Alumni", () => {
  const users: RolePeerUser[] = [
    {
      id: "learner",
      studentProfile: profile("Asha"),
      userPaths: [{
        isActive: true,
        path: { id: "mern", title: "MERN" },
        nodes: [{ status: "COMPLETED", completedAt: new Date() }, { status: "ACTIVE", completedAt: null }],
      }],
    },
    {
      id: "alumnus",
      studentProfile: profile("Ravi"),
      userPaths: [
        {
          isActive: false,
          path: { id: "java", title: "Java Spring" },
          nodes: [
            { status: "COMPLETED", completedAt: new Date("2026-08-17T00:00:00.000Z") },
            { status: "COMPLETED", completedAt: new Date("2026-08-18T00:00:00.000Z") },
          ],
        },
        {
          isActive: true,
          path: { id: "python", title: "Python" },
          nodes: [{ status: "ACTIVE", completedAt: null }],
        },
      ],
    },
  ];

  const result = classifyRoleUsers(users);
  expect(result.learners.map((user) => user.id)).toEqual(["learner"]);
  expect(result.alumni.map((user) => user.id)).toEqual(["alumnus"]);
  expect(result.alumni[0]?.completedPaths[0]?.pathTitle).toBe("Java Spring");
  expect(result.alumni[0]?.alumniSince?.toISOString()).toBe("2026-08-18T00:00:00.000Z");
});

it("technology completion notifies peers and excludes the learner", async () => {
  const notifications: Array<{ userId: string; title: string }> = [];
  let notificationNumber = 0;
  let peerQuery: unknown;
  const tx = {
    competitionActivity: { create: async () => ({ id: "activity-1" }) },
    user: {
      findUniqueOrThrow: async () => ({ id: "learner-1", studentProfile: profile("Asha") }),
    },
    userPath: {
      findMany: async (query: unknown) => {
        peerQuery = query;
        return [{ userId: "peer-1" }, { userId: "peer-2" }];
      },
    },
    notification: {
      create: async ({ data }: { data: { userId: string; title: string } }) => {
        notifications.push(data);
        notificationNumber += 1;
        return { id: `notification-${notificationNumber}`, ...data };
      },
    },
    outboxJob: { create: async () => ({ id: "outbox" }) },
  };
  const context = {
    role: { id: "full-stack", title: "Full Stack Developer" },
    activePath: {
      userId: "learner-1",
      path: { title: "MERN Stack" },
    },
  };

  const result = await recordProgressPeerEffects(
    tx as never,
    context as never,
    "progress-1",
    "React",
    4,
    5,
  );

  expect(notifications.map(({ userId, title }) => ({ userId, title }))).toEqual([
    { userId: "peer-1", title: "Asha completed React" },
    { userId: "peer-2", title: "Asha completed React" },
  ]);
  expect(result.becameAlumni).toBe(true);
  expect(peerQuery).toEqual({
    where: {
      isActive: true,
      userId: { not: "learner-1" },
      path: { roleId: "full-stack" },
      user: { role: "STUDENT", isActive: true },
    },
    distinct: ["userId"],
    select: { userId: true },
  });
});

it("classifyRoleUsers keeps learners out of Alumni until required project nodes are approved", () => {
  const users: RolePeerUser[] = [
    {
      id: "waiting-on-project",
      studentProfile: profile("Meera"),
      userPaths: [{
        isActive: true,
        path: { id: "mern", title: "MERN", requiredProjectNodeIds: ["node-fs0"] },
        nodes: [
          { nodeId: "node-1", status: "COMPLETED", isProgressionRequirement: true, completedAt: new Date("2026-08-18T00:00:00.000Z") },
          { nodeId: "node-fs0", status: "ACTIVE", isProgressionRequirement: true, completedAt: null },
          { nodeId: "node-opt", status: "LOCKED", isProgressionRequirement: false, completedAt: null },
        ],
        projectProgress: [{ nodeId: "node-fs0", status: "SUBMITTED", approvedAt: null }],
      }],
    },
    {
      id: "project-approved",
      studentProfile: profile("Kabir"),
      userPaths: [{
        isActive: true,
        path: { id: "mern", title: "MERN", requiredProjectNodeIds: ["node-fs0"] },
        nodes: [
          { nodeId: "node-1", status: "COMPLETED", isProgressionRequirement: true, completedAt: new Date("2026-08-18T00:00:00.000Z") },
          { nodeId: "node-fs0", status: "COMPLETED", isProgressionRequirement: true, completedAt: new Date("2026-08-20T00:00:00.000Z") },
          { nodeId: "node-opt", status: "ACTIVE", isProgressionRequirement: false, completedAt: null },
        ],
        projectProgress: [{
          nodeId: "node-fs0",
          status: "APPROVED",
          approvedAt: new Date("2026-08-20T00:00:00.000Z"),
        }],
      }],
    },
  ];

  const result = classifyRoleUsers(users);
  expect(result.learners.map((user) => user.id)).toEqual(["waiting-on-project"]);
  expect(result.learners[0]?.percentage).toBe(50);
  expect(result.alumni.map((user) => user.id)).toEqual(["project-approved"]);
  expect(result.alumni[0]?.alumniSince?.toISOString()).toBe("2026-08-20T00:00:00.000Z");
});

it("getPeerContextByUserPathId resolves context by userPathId regardless of active path", async () => {
  let receivedWhere: unknown;
  const db = {
    userPath: {
      findUnique: async (args: { where: unknown }) => {
        receivedWhere = args.where;
        return {
          userId: "student-1",
          pathId: "mern-path",
          user: { role: "STUDENT", isActive: true },
          path: {
            title: "MERN Full Stack",
            role: { id: "mern-role", title: "MERN Developer" },
          },
        };
      },
    },
  };

  const context = await getPeerContextByUserPathId(db as never, "user-path-mern");
  expect(receivedWhere).toEqual({ id: "user-path-mern" });
  expect(context.role.id).toBe("mern-role");
  expect(context.activePath.path.title).toBe("MERN Full Stack");

  const nonStudentDb = {
    userPath: {
      findUnique: async () => ({
        userId: "admin-1",
        pathId: "mern-path",
        user: { role: "ADMIN", isActive: true },
        path: { title: "MERN Full Stack", role: { id: "mern-role", title: "MERN Developer" } },
      }),
    },
  };
  await expect(getPeerContextByUserPathId(nonStudentDb as never, "user-path-mern")).rejects.toThrow(
    PeerUnavailableError,
  );
});
