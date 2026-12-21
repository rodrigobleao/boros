import { afterEach, describe, expect, it, vi } from "vitest";
import { replaceHeart, setup, stopHeart } from "../../test/heart-setup";
import { Heart } from "../heart";
import { refusedWindows } from "./feast";

afterEach(stopHeart);

const RESET_A = "2026-12-22T10:00:00.000Z";
const RESET_B = "2026-12-23T10:00:00.000Z";

const refusal = (resetsAt: string | null) =>
  ({
    type: "rate_limit",
    window: "weekly",
    windowMinutes: null,
    rejected: true,
    resetsAt,
    utilization: null,
    source: "test",
  }) as const;

type Env = ReturnType<typeof setup>;

/** Make the log refuse every `quota.refused` append of `heart` until the returned function is called. */
function failRefusals(heart: Heart): () => void {
  const append = heart.events.append.bind(heart.events);
  const spy = vi.spyOn(heart.events, "append").mockImplementation((event) => {
    if (event.kind === "quota.refused") throw new Error("disk full");
    return append(event);
  });
  return () => spy.mockRestore();
}

const marks = (t: Env) => t.db.all<{ key: string }>("SELECT key FROM kv WHERE key LIKE 'quota.open:%'");
const refusals = (t: Env) =>
  t.db
    .all<{ data: string }>("SELECT data FROM events WHERE kind = 'quota.refused' ORDER BY seq")
    .map((e) => (JSON.parse(e.data) as { resetsAt: string | null }).resetsAt);

describe("RecordingUsageTracker's open-pause record", () => {
  it("keeps no open-pause record for a refusal the log could not store, and records the next one", () => {
    const t = setup({ respond: () => "ok" });
    const restore = failRefusals(t.heart);

    t.heart.usage.onRateLimit("fake", refusal(null));
    expect(refusals(t)).toEqual([]);
    expect(marks(t)).toEqual([]);
    expect(refusedWindows(t.db, "fake")).toEqual([]);

    // The log works again: the same refusal, refused again, is recorded with its mark.
    restore();
    t.heart.usage.onRateLimit("fake", refusal(null));
    expect(refusals(t)).toEqual([null]);
    expect(marks(t)).toEqual([{ key: "quota.open:fake/weekly" }]);
    expect(refusedWindows(t.db, "fake")).toEqual(["weekly"]);
  });

  it("records a refusal with a new reset time on its retry when its first append failed after an earlier refusal", () => {
    const t = setup({ respond: () => "ok" });
    t.heart.usage.onRateLimit("fake", refusal(RESET_A));
    expect(refusals(t)).toEqual([RESET_A]);

    const restore = failRefusals(t.heart);
    t.heart.usage.onRateLimit("fake", refusal(RESET_B));
    restore();
    t.heart.usage.onRateLimit("fake", refusal(RESET_B));
    expect(refusals(t)).toEqual([RESET_A, RESET_B]);
  });

  it("records a refusal on its retry when its first append failed after a change of limits", () => {
    const t = setup({ respond: () => "ok" });
    t.heart.usage.followPlan("fake");
    t.heart.usage.onRateLimit("fake", refusal(RESET_A));
    t.settings.update({ runtimes: { fake: { plan: "a bigger plan" } } });
    t.heart.usage.followPlan("fake");
    expect(t.db.all("SELECT seq FROM events WHERE kind = 'quota.limits_changed'")).toHaveLength(1);

    const restore = failRefusals(t.heart);
    t.heart.usage.onRateLimit("fake", refusal(RESET_A));
    restore();
    t.heart.usage.onRateLimit("fake", refusal(RESET_A));
    expect(refusals(t)).toEqual([RESET_A, RESET_A]);
  });

  it("records a refusal on its retry when its first append failed after a restart", () => {
    const t = setup({ respond: () => "ok" });
    t.heart.usage.onRateLimit("fake", refusal(RESET_A));
    stopHeart();
    const h = new Heart({ ...t.heart.d });
    replaceHeart(h);

    const restore = failRefusals(h);
    h.usage.onRateLimit("fake", refusal(RESET_A));
    restore();
    h.usage.onRateLimit("fake", refusal(RESET_A));
    expect(refusals(t)).toEqual([RESET_A, RESET_A]);
  });
});
