import { Router } from "express";
import { verifyAccessToken } from "../middlewares/authMiddleware";
import {
  getNotifications,
  markNotificationRead,
  updateNotificationPreferences,
} from "../Controller/notificationController";

const router = Router();
router.use(verifyAccessToken);
router.get("/", getNotifications);
router.patch("/preferences", updateNotificationPreferences);
router.patch("/:id/read", markNotificationRead);

export default router;

