import { Router } from "express";
import { verifyAccessToken } from "../middlewares/authMiddleware";
import { deletePushSubscription, getVapidPublicKey, savePushSubscription } from "../Controller/pushController";

const router = Router();
router.use(verifyAccessToken);
router.get("/public-key", getVapidPublicKey);
router.post("/subscriptions", savePushSubscription);
router.delete("/subscriptions/:id", deletePushSubscription);

export default router;

