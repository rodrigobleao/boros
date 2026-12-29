import { describe, expect, it } from "vitest";
import { USUAL_PACES } from "../serve.ts";
import { SERVING_WATCH } from "../watch.ts";

describe("the usual paces of a boros that serves", () => {
  it("are those of the readings, the looks for a daily reading, the log, the watch of the passes, the backups and the looks for issues to read", () => {
    expect(USUAL_PACES).toEqual([60_000, 300_000, 1_000, SERVING_WATCH, 3_600_000, 300_000]);
  });
});
