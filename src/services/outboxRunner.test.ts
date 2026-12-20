import { afterEach, describe, expect, it, vi } from "vitest";
import {
  runOutboxOnce,
  startOutboxScheduler,
  stopOutboxScheduler,
  triggerOutboxProcessing,
} from "./outboxRunner";

const flushImmediate = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("outboxRunner", () => {
  afterEach(() => {
    stopOutboxScheduler();
    vi.useRealTimers();
  });

  it("ignores triggerOutboxProcessing when the scheduler is not started", async () => {
    triggerOutboxProcessing();
    await flushImmediate();
    await expect(runOutboxOnce()).rejects.toThrow("Outbox processor is not configured.");
  });

  it("runs an immediate pass on startup and triggers immediate passes for newly queued jobs", async () => {
    const processor = vi.fn().mockResolvedValue(undefined);
    startOutboxScheduler(processor, 60_000);

    await flushImmediate();
    expect(processor).toHaveBeenCalledTimes(1);
    expect(processor).toHaveBeenCalledWith(20);

    triggerOutboxProcessing();
    triggerOutboxProcessing();
    await flushImmediate();
    expect(processor).toHaveBeenCalledTimes(2);
  });

  it("prevents overlapping runs and coalesces triggers raised mid-pass into one follow-up pass", async () => {
    let releaseFirstPass!: () => void;
    const firstPassGate = new Promise<void>((resolve) => {
      releaseFirstPass = resolve;
    });

    const processor = vi
      .fn()
      .mockImplementationOnce(async () => {
        await firstPassGate;
      })
      .mockResolvedValue(undefined);

    startOutboxScheduler(processor, 60_000);
    expect(processor).toHaveBeenCalledTimes(1);

    const concurrentManualRun = await runOutboxOnce(10, processor);
    expect(concurrentManualRun).toBe(false);

    triggerOutboxProcessing();
    triggerOutboxProcessing();
    expect(processor).toHaveBeenCalledTimes(1);

    releaseFirstPass();
    await flushImmediate();
    await flushImmediate();

    expect(processor).toHaveBeenCalledTimes(2);
  });

  it("resets in-progress state after an error so subsequent runs succeed", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const processor = vi
      .fn()
      .mockRejectedValueOnce(new Error("transient db error"))
      .mockResolvedValueOnce(undefined);

    startOutboxScheduler(processor, 60_000);
    await flushImmediate();

    const recovered = await runOutboxOnce(20, processor);
    expect(recovered).toBe(true);
    expect(processor).toHaveBeenCalledTimes(2);
    consoleErrorSpy.mockRestore();
  });
});
