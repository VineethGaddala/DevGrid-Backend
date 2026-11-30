import type {
  Path,
  StudentProfile,
  User,
  UserPath,
  UserNodeProgress,
  UserProjectProgress,
} from "../generated/prisma/client";

export type PeerProfile = Pick<
  StudentProfile,
  "username" | "firstName" | "lastName" | "avatarUrl"
> | null;

export type RolePeerUser = Pick<User, "id"> & {
  studentProfile: PeerProfile;
  userPaths: Array<
    Pick<UserPath, "isActive"> & {
      path: Pick<Path, "id" | "title"> & {
        pathProjects?: Array<{ id: string }>;
      };
      nodes: Array<Pick<UserNodeProgress, "status" | "completedAt">>;
      projectProgress?: Array<Pick<UserProjectProgress, "pathProjectId" | "status" | "approvedAt">>;
    }
  >;
};
