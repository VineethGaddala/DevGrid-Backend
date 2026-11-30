import { Router } from "express";
import { verifyAccessToken } from "../middlewares/authMiddleware";
import { getMyProjects, getProjectDetail, submitProject } from "../Controller/projectController";

const router = Router();

router.use(verifyAccessToken);
router.get("/my", getMyProjects);
router.get("/:projectId", getProjectDetail);
router.post("/:projectId/submissions", submitProject);

export default router;
