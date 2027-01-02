import {
  askThirdFirstAndSecond,
  books,
  breakTrunk,
  commitSent,
  giveCommand,
  lastRoundAskedBy,
  maps,
  recordLastRoundToldStuck,
  recordRoundSent,
  recordStuckRoundWentOn,
  shopWhoseTrunkBreaks,
  testApplication,
  workOnRequests,
} from "@boros/application/testing";
import { GateNameSchema, type JobsToldStuck, type StreamCommand, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { MAX_STATUS_DETAIL_CHARS } from "../../constants.ts";
import { overview } from "../commands.ts";

const stuckStream = StreamIdSchema.parse("stream-3");
const WAITS = "waiting for the checks at the remote of its whole change";
const SPENT = "(1 session, 1.1k tokens, $0.01, 0s)  $0.01 spent, forecast $50.00";
const ONE_JOB_TOLD =
  ", the checks at the remote were told stuck, 1 job waited for a machine and 0 ran: verify";

const seenStuck = (jobsWaiting: number, ...names: string[]): JobsToldStuck => ({
  stuckJobs: names.map((name) => GateNameSchema.parse(name)),
  jobsWaiting,
  jobsRunning: 0,
});

async function statusWithStuckRound(seen = seenStuck(1, "verify")) {
  const { app } = await askThirdFirstAndSecond();
  const before = await overview(app);
  await recordRoundSent(app, stuckStream, commitSent("a"));
  await recordLastRoundToldStuck(app, stuckStream, seen);
  const readLineOfStream = async () => (await overview(app)).at(-1);
  const give = async (command: StreamCommand) =>
    expect((await giveCommand(app, stuckStream, command)).kind).toBe("accepted");
  return { app, before, readLineOfStream, give };
}

describe("boros status, of a stream whose checks at the remote are told stuck", () => {
  it("says so on its line, with the job that waits and what was seen, and leaves every other line as it was", async () => {
    const { app, before } = await statusWithStuckRound();
    expect(before).toEqual([
      `stream-1  ${WAITS}  ${SPENT}`,
      `stream-2  ${WAITS}  ${SPENT}`,
      `stream-3  ${WAITS}  ${SPENT}`,
    ]);
    expect(await overview(app)).toEqual([
      ...before.slice(0, 2),
      `stream-3  ${WAITS}${ONE_JOB_TOLD}  ${SPENT}`,
    ]);
  });

  it("says nothing of it for an older log, which holds no such event, whether its round was sent or not", async () => {
    const { app } = await askThirdFirstAndSecond();
    const before = await overview(app);
    expect(before.at(-1)).toBe(`stream-3  ${WAITS}  ${SPENT}`);
    await recordRoundSent(app, stuckStream, commitSent("a"));
    expect(await overview(app)).toEqual(before);
  });

  it("names both jobs of one round, in one line and with nothing that commands a terminal", async () => {
    const seen = { ...seenStuck(5, "unit\n  tests", "\u001b[2Jmutation (3)"), jobsRunning: 2 };
    const { readLineOfStream } = await statusWithStuckRound(seen);
    expect(await readLineOfStream()).toBe(
      `stream-3  ${WAITS}, the checks at the remote were told stuck, 5 jobs waited for a machine and 2 ran: unit tests, mutation (3)  ${SPENT}`,
    );
  });

  it("cuts what it says of many jobs to the length of a detail", async () => {
    const names = Array.from({ length: 40 }, (_, index) => `mutation (${index})`);
    const { readLineOfStream } = await statusWithStuckRound(seenStuck(40, ...names));
    const told = (await readLineOfStream())?.split("  ")[1]?.slice(`${WAITS}, `.length);
    expect(told).toMatch(
      /^the checks at the remote were told stuck, 40 jobs waited for a machine and 0 ran: mutation \(0\), .* \[cut\]$/,
    );
    expect(told).toHaveLength(MAX_STATUS_DETAIL_CHARS);
  });

  it("says it no more once the log says that they went on", async () => {
    const { app, before } = await statusWithStuckRound();
    await recordStuckRoundWentOn(app, stuckStream);
    expect(await overview(app)).toEqual(before);
  });

  const refused = { kind: "failed", gate: "static", detail: "expected 2, got 3" } as const;
  it.each([
    ["passed", "assessing what it changed", { kind: "passed" }],
    ["refused the change", "ready, step 1 of 1, attempt 2", { ...refused, certain: true }],
    ["refused it and is asked again", WAITS, refused],
    [
      "could not run",
      "parked: could_not_run. The gate static could not run: expected 2, got 3",
      { ...refused, kind: "could_not_run" },
    ],
  ] as const)("says it no more once the round %s", async (_how, where, outcome) => {
    const { app, readLineOfStream, give } = await statusWithStuckRound();
    const { ask } = await lastRoundAskedBy(app, stuckStream);
    await give({ type: "ReportGates", ask, outcome });
    expect(await readLineOfStream()).toBe(`stream-3  ${where}  ${SPENT}`);
  });

  it("says it neither of a cancelled stream nor of one taken up again that waits for a new round, sent or not", async () => {
    const { app, before, readLineOfStream, give } = await statusWithStuckRound();
    await give({ type: "CancelStream", why: "Not now." });
    expect(await readLineOfStream()).toBe(`stream-3  parked: cancelled. Not now.  ${SPENT}`);
    await give({ type: "ResumeStream" });
    expect(await overview(app)).toEqual(before);
    await recordRoundSent(app, stuckStream, commitSent("c"));
    expect(await overview(app)).toEqual(before);

    await recordLastRoundToldStuck(app, stuckStream);
    expect(await readLineOfStream()).toBe(`stream-3  ${WAITS}${ONE_JOB_TOLD}  ${SPENT}`);
  });

  it("says of one that waits for a refused trunk only that", async () => {
    const parts = shopWhoseTrunkBreaks();
    const app = testApplication(parts);
    breakTrunk(parts.world);
    await workOnRequests(app, books, maps);
    const before = await overview(app);
    await recordRoundSent(app, books, commitSent("a"));
    await recordLastRoundToldStuck(app, books);
    expect(before[0]).toContain("waiting for the trunk, which the check verify refuses by itself");
    expect(await overview(app)).toEqual(before);
  });
});
