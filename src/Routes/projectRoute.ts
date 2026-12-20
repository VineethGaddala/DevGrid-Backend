import { Router } from "express";
import { verifyAccessToken } from "../middlewares/authMiddleware";
import { projectSubmissionRateLimiter } from "../middlewares/rateLimitMiddleware";
import { getMyProjects, getProjectDetail, submitProject } from "../Controller/projectController";

const router = Router();

router.use(verifyAccessToken);
router.get("/my", getMyProjects);
router.get("/:projectId", getProjectDetail);
router.post("/:projectId/submissions", projectSubmissionRateLimiter, submitProject);

export default router;
