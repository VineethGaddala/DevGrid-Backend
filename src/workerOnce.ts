import "dotenv/config";
import { prisma } from "./lib/prisma";
import { processOutboxBatch } from "./services/notificationService";

const run = async () => {
  try {
    await processOutboxBatch(1);
  } catch (error) {
    console.error("Outbox cron run failed:", error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
};

void run();
