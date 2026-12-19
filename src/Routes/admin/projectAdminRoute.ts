import { Router } from "express";
import {
  createProject,
  deleteProject,
  getProjectById,
  listProjects,
  listProjectSubmissions,
  retryProjectSubmissionAiReview,
  retryProjectSubmissionAuthenticity,
  reviewProjectSubmission,
  updateProject,
} from "../../Controller/admin/projectAdminController";

const router = Router();

router.get("/", listProjects);
router.post("/", createProject);
router.get("/submissions", listProjectSubmissions);
router.post("/submissions/:submissionId/ai-review/retry", retryProjectSubmissionAiReview);
router.post("/submissions/:submissionId/authenticity/retry", retryProjectSubmissionAuthenticity);
router.patch("/submissions/:submissionId/review", reviewProjectSubmission);
router.get("/:id", getProjectById);
router.put("/:id", updateProject);
router.delete("/:id", deleteProject);

export default router;
