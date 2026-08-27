import "dotenv/config";
import { processOutboxBatch } from "./services/notificationService";

const LOOP_INTERVAL_MS = 15_000;
let running = false;

const runWorkerPass = async () => {
  if (running) return;
  running = true;
  try {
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
