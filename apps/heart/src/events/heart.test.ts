import { afterEach, describe, expect, it } from "vitest";
import { setup, stopHeart, until } from "../../test/heart-setup";

afterEach(stopHeart);

describe("the heart's event log", () => {
  it("prunes system events past 90 days when the janitor sweeps", async () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const { heart } = setup({}, undefined, { now: () => now });
    heart.events.append({
      kind: "heart.started",
      project: "",
      card: null,
      actor: "heart",
      data: { version: "v0.4.0" },
    });
    now = new Date("2026-05-01T00:00:00.000Z");
    await heart.janitor.sweep();
    expect(heart.events.after(0, 10)).toEqual([]);
  });

  it("ends its consumers' retries when the heart stops", async () => {
    const { heart } = setup({});
    let attempts = 0;
    heart.eventConsumers.register("broken", () => {
      attempts += 1;
      throw new Error("boom");
    });
    heart.events.append({
      kind: "heart.started",
      project: "",
      card: null,
      actor: "heart",
      data: { version: "v0.4.0" },
    });
    await until(() => attempts > 0);
    heart.stop();
    // The first retry would come after one second.
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    expect(attempts).toBe(1);
  });
});
