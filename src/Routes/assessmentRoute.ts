import { Router } from "express";
import { getAssessmentStatus, startAssessmentStage } from "../Controller/assessmentController";
import { verifyAccessToken } from "../middlewares/authMiddleware";

const router = Router();
router.get("/nodes/:nodeId/resources/:resourceId", verifyAccessToken, getAssessmentStatus);
router.post("/:assessmentId/stages/start", verifyAccessToken, startAssessmentStage);
export default router;
