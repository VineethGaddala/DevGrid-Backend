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
        requiredProjectNodeIds?: string[];
      };
      nodes: Array<
        Pick<UserNodeProgress, "status" | "completedAt"> & {
          nodeId?: string;
          isProgressionRequirement?: boolean;
        }
      >;
      projectProgress?: Array<Pick<UserProjectProgress, "nodeId" | "status" | "approvedAt">>;
    }
  >;
};
