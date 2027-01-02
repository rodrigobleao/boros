import { summaryOver, WorkSummarySchema } from "@boros/application";
import {
  books,
  breakTrunk,
  maps,
  prices,
  shopWhoseTrunkBreaks,
  testApplication,
  workAfter,
  workOnRequests,
} from "@boros/application/testing";
import { MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { summaryLines } from "../summary.ts";

describe("boros summary, of a trunk that a check refuses by itself", () => {
  it("says it right after what reached the trunk while it lasts, and nothing of it once it is over", async () => {
    const parts = shopWhoseTrunkBreaks();
    const { world, clock, project } = parts;
    const app = testApplication(parts);
    breakTrunk(world);
    await workOnRequests(app, books, maps, prices);
    const summary = async () => summaryLines(await summaryOver(app, project, 1));
    expect((await summary()).slice(5, 8)).toEqual([
      "reached the trunk: nothing",
      `The trunk of the project shop is red at ${world.trunk} for the check verify, which has refused it without the change of any stream since 1970-01-01T00:00:01.000Z. Streams that wait for it: 3. They go on by themselves once it moves or the check passes there, and a request that mends it is judged as usual. The check reported: The check verify refused the work: build.txt:1 the build does not start`,
      "stopped: nothing",
    ]);

    world.memory.repository.land("build.txt", "works again\n");
    await workAfter({ app, clock }, MS_PER_MINUTE);
    const mended = await summary();
    expect(mended.slice(5, 10)).toEqual([
      "reached the trunk:",
      expect.stringMatching(/^ {2}books /),
      expect.stringMatching(/^ {2}maps /),
      expect.stringMatching(/^ {2}prices /),
      "stopped: nothing",
    ]);
    expect(mended.join("\n")).not.toContain("is red at");
  });

  it("says nothing of it in a summary written before boros noticed one", async () => {
    const parts = shopWhoseTrunkBreaks();
    const { checksThatRefuseTheTrunk, ...older } = await summaryOver(
      testApplication(parts),
      parts.project,
      1,
    );
    expect(checksThatRefuseTheTrunk).toEqual([]);
    expect(WorkSummarySchema.parse(older).checksThatRefuseTheTrunk).toEqual([]);
  });
});
