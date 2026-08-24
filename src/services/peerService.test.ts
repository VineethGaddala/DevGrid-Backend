import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateProgress,
  classifyRoleUsers,
  rankLeaderboardRows,
  recordProgressPeerEffects,
  type RolePeerUser,
} from "./peerService";

const profile = (firstName: string) => ({
  username: null,
  firstName,
  lastName: null,
  avatarUrl: null,
});

test("calculateProgress normalizes completed technologies by path size", () => {
  assert.deepEqual(
    calculateProgress([
      { status: "COMPLETED" },
      { status: "ACTIVE" },
      { status: "COMPLETED" },
      { status: "LOCKED" },
    ]),
    { completed: 2, total: 4, percentage: 50 },
  );
  assert.deepEqual(calculateProgress([]), { completed: 0, total: 0, percentage: 0 });
});

test("rankLeaderboardRows assigns dense ranks for tied progress", () => {
  const ranked = rankLeaderboardRows([
    { id: "one", displayName: "Arun", percentage: 75 },
    { id: "two", displayName: "Bina", percentage: 100 },
    { id: "three", displayName: "Chitra", percentage: 75 },
    { id: "four", displayName: "Dev", percentage: 50 },
  ]);

  assert.deepEqual(
    ranked.map(({ id, rank }) => ({ id, rank })),
    [
      { id: "two", rank: 1 },
      { id: "one", rank: 2 },
      { id: "three", rank: 2 },
      { id: "four", rank: 3 },
    ],
  );
});

test("classifyRoleUsers permanently moves users with a completed role path to Alumni", () => {
  const users: RolePeerUser[] = [
    {
      id: "learner",
      studentProfile: profile("Asha"),
      userPaths: [{
        id: "learner-path",
        pathId: "mern",
        isActive: true,
        updatedAt: new Date("2026-08-20T00:00:00.000Z"),
        path: { id: "mern", title: "MERN", roleId: "full-stack" },
        technologies: [{ status: "COMPLETED", completedAt: new Date() }, { status: "ACTIVE", completedAt: null }],
      }],
    },
    {
      id: "alumnus",
      studentProfile: profile("Ravi"),
      userPaths: [
        {
          id: "completed-path",
          pathId: "java",
          isActive: false,
          updatedAt: new Date("2026-08-18T00:00:00.000Z"),
          path: { id: "java", title: "Java Spring", roleId: "full-stack" },
          technologies: [
            { status: "COMPLETED", completedAt: new Date("2026-08-17T00:00:00.000Z") },
            { status: "COMPLETED", completedAt: new Date("2026-08-18T00:00:00.000Z") },
          ],
        },
        {
          id: "new-path",
          pathId: "python",
          isActive: true,
          updatedAt: new Date("2026-08-19T00:00:00.000Z"),
          path: { id: "python", title: "Python", roleId: "full-stack" },
          technologies: [{ status: "ACTIVE", completedAt: null }],
        },
      ],
    },
  ];

  const result = classifyRoleUsers(users);
  assert.deepEqual(result.learners.map((user) => user.id), ["learner"]);
  assert.deepEqual(result.alumni.map((user) => user.id), ["alumnus"]);
  assert.equal(result.alumni[0]?.completedPaths[0]?.pathTitle, "Java Spring");
  assert.equal(result.alumni[0]?.alumniSince?.toISOString(), "2026-08-18T00:00:00.000Z");
});

test("technology completion sends a personal notification and excludes the learner from peer notifications", async () => {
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

  assert.deepEqual(notifications.map(({ userId, title }) => ({ userId, title })), [
    { userId: "learner-1", title: "Congratulations! You have completed React." },
    { userId: "peer-1", title: "Asha completed React" },
    { userId: "peer-2", title: "Asha completed React" },
  ]);
  assert.equal(result.becameAlumni, true);
  assert.deepEqual(peerQuery, {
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
