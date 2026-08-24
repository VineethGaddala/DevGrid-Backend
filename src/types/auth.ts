import type { StudentProfile, User, UserRole, UserState } from "../generated/prisma/client";

export type TokenUser = Pick<User, "id" | "role" | "state"> & {
  studentProfile?: Pick<StudentProfile, "careerPath"> | null;
};

export interface AccessTokenPayload {
  sub: string;
  role: UserRole;
  sid: string;
  state: UserState;
  techRole: string | null;
}

export interface RefreshTokenPayload {
  sub: string;
  sid: string;
}
