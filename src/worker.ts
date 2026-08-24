import "dotenv/config";
import { enqueueWeeklyDigests, processOutboxBatch } from "./services/notificationService";

const LOOP_INTERVAL_MS = 15_000;
const MAINTENANCE_INTERVAL_MS = 5 * 60_000;
let running = false;
let lastMaintenanceAt = 0;

const runWorkerPass = async () => {
  if (running) return;
  running = true;
  try {
    if (Date.now() - lastMaintenanceAt >= MAINTENANCE_INTERVAL_MS) {
      await enqueueWeeklyDigests();
      lastMaintenanceAt = Date.now();
    }
    await processOutboxBatch();
  } catch (error) {
    console.error("Peer notification worker pass failed:", error);
  } finally {
    running = false;
  }
};

const start = async () => {
  console.log("DevGrid peer notification worker started.");
  await runWorkerPass();
  setInterval(runWorkerPass, LOOP_INTERVAL_MS);
};

void start();
