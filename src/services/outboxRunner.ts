const DEFAULT_OUTBOX_INTERVAL_MS = 15_000;
const DEFAULT_OUTBOX_BATCH_SIZE = 20;

export type OutboxBatchProcessor = (batchSize?: number) => Promise<void>;

let activeProcessor: OutboxBatchProcessor | null = null;
let outboxRunInProgress = false;
let rerunRequested = false;
let dispatchScheduled = false;
let schedulerTimer: ReturnType<typeof setInterval> | null = null;

/** Runs one outbox drain pass (and coalesced follow-up triggers) without overlapping. */
export const runOutboxOnce = async (
  batchSize = DEFAULT_OUTBOX_BATCH_SIZE,
  processor: OutboxBatchProcessor | null = activeProcessor,
): Promise<boolean> => {
  if (!processor) {
    throw new Error("Outbox processor is not configured.");
  }
  if (outboxRunInProgress) {
    rerunRequested = true;
    return false;
  }

  outboxRunInProgress = true;
  try {
    do {
      rerunRequested = false;
      await processor(batchSize);
    } while (rerunRequested);
    return true;
  } finally {
    rerunRequested = false;
    outboxRunInProgress = false;
  }
};

/**
 * Schedules an immediate outbox pass after committing new jobs while the API
 * scheduler is running. Safe no-op in isolated tests without a running server.
 */
export const triggerOutboxProcessing = (): void => {
  if (!activeProcessor || !schedulerTimer) return;
  if (outboxRunInProgress) {
    rerunRequested = true;
    return;
  }
  if (dispatchScheduled) return;

  dispatchScheduled = true;
  setImmediate(() => {
    dispatchScheduled = false;
    if (!activeProcessor || !schedulerTimer) return;
    void runOutboxOnce().catch((error) => {
      console.error("Triggered outbox run failed:", error);
    });
  });
};

/** Starts the in-process outbox sweep (immediate startup pass + periodic fallback). */
export const startOutboxScheduler = (
  processor: OutboxBatchProcessor,
  intervalMs = DEFAULT_OUTBOX_INTERVAL_MS,
): void => {
  activeProcessor = processor;
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
  }

  schedulerTimer = setInterval(() => {
    void runOutboxOnce().catch((error) => {
      console.error("Scheduled outbox run failed:", error);
    });
  }, intervalMs);

  void runOutboxOnce().catch((error) => {
    console.error("Initial outbox run failed:", error);
  });
};

/** Stops the in-process outbox scheduler and clears pending dispatch state. */
export const stopOutboxScheduler = (): void => {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
  activeProcessor = null;
  dispatchScheduled = false;
  rerunRequested = false;
};
