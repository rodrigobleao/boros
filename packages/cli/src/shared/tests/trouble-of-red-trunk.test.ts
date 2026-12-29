import { describeRedTrunkAsFirstTold, MAX_REPORT_SHOWN_CHARS, MAX_TROUBLE_CHARS } from "@boros/application";
import {
  books,
  breakTrunk,
  maps,
  mending,
  prices,
  shopWhoseTrunkBreaks,
  testApplication,
  workAfter,
  workOnRequests,
} from "@boros/application/testing";
import {
  CommitIdSchema,
  GateNameSchema,
  ID_MAX_CHARS,
  InstantSchema,
  MAX_GATE_NAME_CHARS,
  MS_PER_MINUTE,
  ProjectIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TroublesSaidOnce } from "../troubles.ts";

describe("a trunk that a check refuses by itself, as boros says it to its owner", () => {
  it("is said once with three streams that wait for it, and once more when a fourth has mended it", async () => {
    const said: string[] = [];
    const parts = shopWhoseTrunkBreaks();
    const { world, clock, policy } = parts;
    const app = testApplication({ ...parts, troubles: new TroublesSaidOnce((words) => said.push(words)) });
    breakTrunk(world);
    await workOnRequests(app, books, maps, prices);
    const { trunk } = world;
    await workAfter({ app, clock }, policy.revisit.afterMinutes * MS_PER_MINUTE);
    const red = `The trunk of the project shop is red at ${trunk} for the check verify, which has refused it without the change of any stream since 1970-01-01T00:00:01.000Z. Streams that waited for it when this was first told: 1, and \`boros status\` says how many wait now. They go on by themselves once it moves or the check passes there, and a request that mends it is judged as usual. By then the check had reported: The check verify refused the work: build.txt:1 the build does not start`;
    expect(said).toEqual([red]);

    await workOnRequests(app, mending);
    await workAfter({ app, clock }, MS_PER_MINUTE);
    await workAfter({ app, clock }, MS_PER_MINUTE);
    expect(said).toEqual([
      red,
      `The wait for the trunk of the project shop, red at ${trunk} for the check verify, is over: the trunk moved, and the streams that waited are judged again on top of it.`,
    ]);
  });

  it("fits whole in a trouble with the longest names and the longest report", () => {
    const told = {
      streams: Array.from({ length: 1_000 }, () => books),
      detail: "x".repeat(MAX_REPORT_SHOWN_CHARS + 1),
    };
    const red = {
      project: ProjectIdSchema.parse("p".repeat(ID_MAX_CHARS)),
      commit: CommitIdSchema.parse("a".repeat(64)),
      gate: GateNameSchema.parse("g".repeat(MAX_GATE_NAME_CHARS)),
      since: InstantSchema.parse(1_700_000_000_000),
    };
    const words = describeRedTrunkAsFirstTold({ ...red, ...told }, told);
    expect(words.length).toBeLessThanOrEqual(MAX_TROUBLE_CHARS);
  });
});
