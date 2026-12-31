import { beforeEach, describe, expect, it, vi } from "vitest";
import { LONGEST_TEXT_OF_LOOK_CHARS } from "../constants.ts";
import { looksKeptInFolder } from "../looks-kept.ts";
import { jobOnMachineInMemory } from "../testing/machine-in-memory.ts";
import { answerNextPsWith, execFile, failureOfPs } from "../testing/played-ps.ts";
import { inspectJob } from "../where-job-is.ts";

vi.mock("node:fs", async (actual) => ({
  ...(await actual<object>()),
  existsSync: () => false,
}));
vi.mock("node:child_process", async (actual) => ({
  ...(await actual<object>()),
  execFile: (await import("../testing/played-ps.ts")).execFile,
}));
vi.mock("node:timers/promises", async () => ({
  setTimeout: (await import("../testing/machine-in-memory.ts")).sleep,
}));

const NOT_THERE = { failure: failureOfPs("Command failed: /bin/ps\n", { code: 1 }) };
const KEPT_OF_NOT_THERE = {
  kind: "ps_exited",
  exitCode: 1,
  isCutByLimit: false,
  printed: "",
  complaint: "Command failed: /bin/ps\n",
};
const ROW_OF_ANOTHER = "Ss   Thu Dec  3 10:00:00 2026    \n";
const LONGEST = "a".repeat(LONGEST_TEXT_OF_LOOK_CHARS);
const TOO_LONG = `${LONGEST}b`;

const job = jobOnMachineInMemory();
beforeEach(() => {
  execFile.mockReset();
});

async function answersKept(): Promise<unknown[]> {
  expect(await inspectJob(job.dir)).toEqual({ state: "lost" });
  return looksKeptInFolder(job.dir).flatMap(({ looks }) => looks.map(({ answer }) => answer));
}

describe("what is kept of an answer of ps", () => {
  it.each([
    {
      what: "that ended well and said nothing",
      played: { rows: "" },
      kept: { kind: "ps_exited", exitCode: 0, isCutByLimit: false, printed: "" },
    },
    {
      what: "that was cut, with no error and an empty text",
      played: { killed: true, isOutputWhole: false },
      kept: { kind: "ps_cut_before_exit", printed: "" },
    },
    {
      what: "that was cut and ended by its signal",
      played: { killed: true, rows: "S", failure: failureOfPs("Command failed", { signal: "SIGTERM" }) },
      kept: { kind: "ps_signalled", signal: "SIGTERM", isCutByLimit: true, printed: "S" },
    },
    {
      what: "that was cut and exits as for one that is not there",
      played: { ...NOT_THERE, killed: true },
      kept: { ...KEPT_OF_NOT_THERE, isCutByLimit: true },
    },
    {
      what: "that was ended by a signal of another",
      played: { failure: failureOfPs("Command failed", { code: null, signal: "SIGKILL" }) },
      kept: { kind: "ps_signalled", signal: "SIGKILL", isCutByLimit: false, printed: "" },
    },
    {
      what: "that could not be asked",
      played: { failure: failureOfPs("spawn /bin/ps EAGAIN", { code: "EAGAIN" }), isOutputWhole: false },
      kept: { kind: "ps_not_asked", why: "spawn /bin/ps EAGAIN" },
    },
    {
      what: "that shows another program with the number of the job",
      played: { rows: ROW_OF_ANOTHER },
      kept: { kind: "ps_exited", exitCode: 0, isCutByLimit: false, printed: ROW_OF_ANOTHER },
    },
  ])("is all that it said, between two for a process that is not there, for one $what", async (one) => {
    for (const played of [NOT_THERE, one.played, NOT_THERE]) answerNextPsWith(played);
    const kept = await answersKept();
    expect(kept.slice(0, 2)).toEqual([KEPT_OF_NOT_THERE, one.kept]);
  });

  it("is why the system refused to start ps", async () => {
    answerNextPsWith(NOT_THERE);
    execFile.mockImplementationOnce(() => {
      throw new Error("spawn EPERM");
    });
    answerNextPsWith(NOT_THERE);
    expect((await answersKept())[1]).toEqual({ kind: "ps_not_asked", why: "Error: spawn EPERM" });
  });

  it("is the start of each text that is longer than the bound, and all of one that is as long", async () => {
    const texts = [
      { said: LONGEST, kept: LONGEST },
      { said: TOO_LONG, kept: LONGEST },
    ];
    for (const { said, kept } of texts) {
      answerNextPsWith(NOT_THERE);
      answerNextPsWith({ rows: said, failure: failureOfPs(said, { code: 2 }) });
      answerNextPsWith({ rows: said, failure: failureOfPs("ended", { signal: "SIGKILL" }) });
      answerNextPsWith({ rows: said, killed: true });
      answerNextPsWith({ failure: failureOfPs(said) });
      answerNextPsWith(NOT_THERE);
      expect(await answersKept()).toEqual([
        KEPT_OF_NOT_THERE,
        { kind: "ps_exited", exitCode: 2, isCutByLimit: false, printed: kept, complaint: kept },
        { kind: "ps_signalled", signal: "SIGKILL", isCutByLimit: false, printed: kept },
        { kind: "ps_cut_before_exit", printed: kept },
        { kind: "ps_not_asked", why: kept },
        KEPT_OF_NOT_THERE,
      ]);
    }
  });
});
