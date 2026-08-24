import { Router } from "express";
import { verifyAccessToken } from "../middlewares/authMiddleware";
import {
  addCheer,
  getAlumni,
  getCommunityFeed,
  getLeaderboard,
  getPeerMe,
  streamPeers,
} from "../Controller/peerController";

const router = Router();
router.use(verifyAccessToken);
router.get("/me", getPeerMe);
router.get("/leaderboard", getLeaderboard);
router.get("/alumni", getAlumni);
router.get("/feed", getCommunityFeed);
router.get("/stream", streamPeers);
router.post("/activities/:activityId/cheers", addCheer);

export default router;
