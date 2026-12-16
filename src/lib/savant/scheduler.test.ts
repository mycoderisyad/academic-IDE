import { describe, expect, it } from "vitest";
import { Scheduler } from "./scheduler";

/** Virtual clock: sleeping advances time instead of waiting. */
function harness(options: ConstructorParameters<typeof Scheduler>[0] = {}) {
  let time = 10 * 60_000; // exactly at a minute boundary
  const waits: { reason: string; ms: number }[] = [];
  const scheduler = new Scheduler({
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
    random: () => 0.5,
    onWait: (w) => waits.push(w),
    ...options,
  });
  return { scheduler, waits, now: () => time };
}

const err = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

describe("Scheduler", () => {
  it("lets one ~3.9M request through per minute and holds the second", async () => {
    const { scheduler, waits, now } = harness();
    const started: number[] = [];
    await scheduler.run(3_900_000, async () => void started.push(now()));
    await scheduler.run(3_900_000, async () => void started.push(now()));
    expect(started[1] - started[0]).toBeGreaterThanOrEqual(60_000);
    expect(waits.some((w) => w.reason === "window")).toBe(true);
  });

  it("runs small requests in the same minute without waiting", async () => {
    const { scheduler, waits } = harness();
    await Promise.all([1, 2, 3].map(() => scheduler.run(30_000, async () => 1)));
    expect(waits).toHaveLength(0);
  });

  it("retries 429 with backoff and then succeeds", async () => {
    const { scheduler, waits } = harness();
    let calls = 0;
    const out = await scheduler.run(1_000, async () => {
      calls += 1;
      if (calls < 3) throw err(429);
      return "ok";
    });
    expect(out).toBe("ok");
    expect(calls).toBe(3);
    expect(waits.filter((w) => w.reason.startsWith("retry")).map((w) => w.ms)).toEqual([1500, 3000]);
  });

  it("does not retry client errors", async () => {
    const { scheduler } = harness();
    let calls = 0;
    await expect(
      scheduler.run(1_000, async () => {
        calls += 1;
        throw err(400);
      }),
    ).rejects.toThrow("HTTP 400");
    expect(calls).toBe(1);
  });

  it("gives up after maxAttempts", async () => {
    const { scheduler } = harness({ maxAttempts: 2 });
    let calls = 0;
    await expect(
      scheduler.run(1_000, async () => {
        calls += 1;
        throw err(529);
      }),
    ).rejects.toThrow("HTTP 529");
    expect(calls).toBe(2);
  });

  it("rejects a request that can never fit the per-minute limit", async () => {
    const { scheduler } = harness();
    await expect(scheduler.run(6_000_000, async () => 1)).rejects.toThrow(/never fit/);
  });
});
