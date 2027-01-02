import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { UnderWay, Work } from "../../ports.ts";
import { TEST_PROJECT } from "../../testing/fakes.ts";
import { issuesUnderReading } from "../../testing/readings-of-issues.ts";
import { isDailyReadingUnderWay, isReadingOfIssuesUnderWay } from "../issues-rounds.ts";

const { app } = issuesUnderReading();

const workOf = (id: string, stream: string = TEST_PROJECT.id): Work => ({
  kind: "run",
  ref: { stream: StreamIdSchema.parse(stream), id: EffectIdSchema.parse(id) },
});

async function kindsUnderWay(...work: Work[]) {
  const underWay: UnderWay = { ...app.underWay, list: async () => work };
  return {
    daily: await isDailyReadingUnderWay({ underWay }, TEST_PROJECT),
    issues: await isReadingOfIssuesUnderWay({ underWay }, TEST_PROJECT),
  };
}

describe("a reading of a project that is under way", () => {
  it("is told by the name of its run, of the daily reading and of the one of its issues apart", async () => {
    expect(await kindsUnderWay()).toEqual({ daily: false, issues: false });
    expect(await kindsUnderWay(workOf("propose-1766818800000-1"))).toEqual({ daily: true, issues: false });
    expect(await kindsUnderWay(workOf("propose-issues-1766818800000-1"))).toEqual({
      daily: false,
      issues: true,
    });
  });

  it("is no run of an interview, which hides neither kind of reading beside it", async () => {
    const interview = workOf("interview-issues-1");
    expect(await kindsUnderWay(interview)).toEqual({ daily: false, issues: false });
    expect(await kindsUnderWay(interview, workOf("propose-5-1"))).toEqual({ daily: true, issues: false });
    expect(await kindsUnderWay(interview, workOf("propose-issues-5-1"))).toEqual({
      daily: false,
      issues: true,
    });
  });

  it("is none of another project, and no work of a stream", async () => {
    const others = [workOf("propose-issues-5-1", "blog"), workOf("propose-5-1", "blog"), workOf("run-1")];
    expect(await kindsUnderWay(...others)).toEqual({ daily: false, issues: false });
  });

  it.each([
    ["propose-1766818800000-1", { daily: true, issues: false }],
    ["propose-issues-1766818800000-1", { daily: false, issues: true }],
  ])(
    "is looked for among the runs of the stream of the project, and never among everything under way: %s",
    async (id, expected) => {
      const { ref } = workOf(id);
      const underWay: UnderWay = {
        ...app.underWay,
        list: () => Promise.reject(new Error("Everything under way was asked for.")),
        listRunsUnderWayOfStream: async (stream) => (stream === ref.stream ? [ref] : []),
      };

      expect({
        daily: await isDailyReadingUnderWay({ underWay }, TEST_PROJECT),
        issues: await isReadingOfIssuesUnderWay({ underWay }, TEST_PROJECT),
      }).toEqual(expected);
    },
  );
});
