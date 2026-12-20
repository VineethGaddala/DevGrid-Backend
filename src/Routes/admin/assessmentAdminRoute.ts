import { Router } from "express";
import { assessmentGenerationRateLimiter } from "../../middlewares/rateLimitMiddleware";
import {
  approveAllQuestions,
  approveQuestion,
  listQuestions,
  publishAssessment,
  rejectQuestion,
  requestGeneration,
  unpublishAssessment,
  updateQuestion,
} from "../../Controller/admin/assessmentAdminController";

const router = Router();
router.post("/:assessmentId/generate", assessmentGenerationRateLimiter, requestGeneration);
router.get("/:assessmentId/questions", listQuestions);
router.patch("/:assessmentId/questions/:questionId", updateQuestion);
router.post("/:assessmentId/questions/approve-all", approveAllQuestions);
router.post("/:assessmentId/questions/:questionId/approve", approveQuestion);
router.post("/:assessmentId/questions/:questionId/reject", rejectQuestion);
router.post("/:assessmentId/publish", publishAssessment);
router.post("/:assessmentId/unpublish", unpublishAssessment);
export default router;
