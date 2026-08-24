export interface PeerSummary {
  status: "LEARNER" | "ALUMNI";
  rank: number | null;
  learnerCount: number;
  alumniCount: number;
  completedPaths: Array<{
    pathId: string;
    pathTitle: string;
    completedAt: Date | null;
  }>;
}
