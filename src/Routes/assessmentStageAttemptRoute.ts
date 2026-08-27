import { Router } from "express";
import { recordAssessmentIntegrityEvent, submitAssessmentStage } from "../Controller/assessmentController";
import { verifyAccessToken } from "../middlewares/authMiddleware";

const router = Router();
router.post("/:stageAttemptId/submit", verifyAccessToken, submitAssessmentStage);
router.post("/:stageAttemptId/integrity-events", verifyAccessToken, recordAssessmentIntegrityEvent);
export default router;
