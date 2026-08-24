import type {
  Path,
  StudentProfile,
  User,
  UserPath,
  UserTechnologyProgress,
} from "../generated/prisma/client";

export type PeerProfile = Pick<
  StudentProfile,
  "username" | "firstName" | "lastName" | "avatarUrl"
> | null;

export type RolePeerUser = Pick<User, "id"> & {
  studentProfile: PeerProfile;
  userPaths: Array<
    Pick<UserPath, "isActive"> & {
      path: Pick<Path, "id" | "title">;
      technologies: Array<Pick<UserTechnologyProgress, "status" | "completedAt">>;
    }
  >;
};
