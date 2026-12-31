import { beforeEach, describe, expect, it, vi } from "vitest";
import { startOf as startOfAfterAFewLooks } from "../index.ts";
import { NoAnswerAboutProcesses } from "../no-answer.ts";
import { startOf } from "../process-table.ts";
import { sleep } from "../testing/machine-in-memory.ts";
import { answerNextPsWith, CUT_ANSWERS, execFile, failureOfPs } from "../testing/played-ps.ts";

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

const TIME_ZONE = vi.hoisted(() => {
  process.env["TZ"] = "America/Sao_Paulo";
  return process.env["TZ"];
});

const PID = 4242;
const STARTED = "Thu Dec  3 10:00:00 2026";
const ROW = `Ss   ${STARTED}    \n`;
const NOT_THERE = failureOfPs("Command failed: /bin/ps\n", { code: 1 });
const CUT = "ps was cut by its limit of 5000 ms";

const noAnswer = (why: string) => new NoAnswerAboutProcesses(why);

beforeEach(() => {
  execFile.mockReset();
  sleep.mockReset();
});

describe("one look at a process, on a system that keeps no /proc", () => {
  it("tells the start of one that is there, as ps prints it in plain English and in the time zone of boros", async () => {
    answerNextPsWith({ rows: ROW });
    expect(await startOf(PID)).toBe(STARTED);
    expect(execFile).toHaveBeenCalledExactlyOnceWith(
      "/bin/ps",
      ["-o", "stat=,lstart=", "-p", "4242"],
      expect.objectContaining({
        env: expect.objectContaining({ LC_ALL: "C", TZ: TIME_ZONE }),
        timeout: 5_000,
      }),
      expect.any(Function),
    );
  });

  it.each([
    { what: "ps exits as it does for one that is not there", played: { failure: NOT_THERE } },
    { what: "it ended and was not collected yet", played: { rows: `Z    ${STARTED}\n` } },
    { what: "it ended and ps says no more than that", played: { rows: "Z+\n" } },
  ])("tells that it is gone when $what", async ({ played }) => {
    answerNextPsWith(played);
    expect(await startOf(PID)).toBeUndefined();
  });

  it("is no answer when ps was cut by its limit, whatever came with it", async () => {
    for (const cut of CUT_ANSWERS) {
      answerNextPsWith(cut);
      await expect(startOf(PID), cut.how).rejects.toThrow(noAnswer(CUT));
      answerNextPsWith({ ...cut, rows: ROW });
      await expect(startOf(PID), cut.how).rejects.toThrow(noAnswer(CUT));
    }
  });

  it.each([
    {
      what: "ps ended well and said nothing",
      played: { rows: "\n" },
      why: "ps does not say when process 4242 started",
    },
    {
      what: "ps ended well and said no start of a living one",
      played: { rows: "S\n" },
      why: "ps does not say when process 4242 started",
    },
    {
      what: "ps exits as for one that is not there and shows it",
      played: { rows: ROW, failure: NOT_THERE },
      why: "Command failed: /bin/ps\n",
    },
    {
      what: "ps exits with another code",
      played: { failure: failureOfPs("Command failed: 2", { code: 2 }) },
      why: "Command failed: 2",
    },
    {
      what: "ps was ended by a signal",
      played: { failure: failureOfPs("Command failed: /bin/ps", { code: null, signal: "SIGKILL" }) },
      why: "ps was ended by SIGKILL",
    },
    {
      what: "ps could not be started",
      played: { failure: failureOfPs("spawn /bin/ps EAGAIN", { code: "EAGAIN" }), isOutputWhole: false },
      why: "spawn /bin/ps EAGAIN",
    },
    {
      what: "there was no room to open the output of ps",
      played: { failure: failureOfPs("spawn /bin/ps EMFILE", { code: "EMFILE" }), hasOutput: false },
      why: "spawn /bin/ps EMFILE",
    },
    {
      what: "ps failed and nothing says how",
      played: { failure: failureOfPs("something else") },
      why: "something else",
    },
  ])("is no answer, with why, when $what", async ({ played, why }) => {
    answerNextPsWith(played);
    await expect(startOf(PID)).rejects.toThrow(noAnswer(why));
  });

  it("is no answer when the system refuses to start ps at once", async () => {
    execFile.mockImplementationOnce(() => {
      throw new Error("spawn EPERM");
    });
    await expect(startOf(PID)).rejects.toThrow(noAnswer("Error: spawn EPERM"));
  });
});

describe("the start of a process, as other packages ask for it", () => {
  it("is looked for again after a pause when there was no answer", async () => {
    answerNextPsWith({});
    answerNextPsWith({ killed: true });
    answerNextPsWith({ rows: ROW });
    expect(await startOfAfterAFewLooks(PID)).toBe(STARTED);
    expect(sleep.mock.calls).toEqual([[200], [200]]);
  });

  it("fails with why after the third look without an answer", async () => {
    answerNextPsWith({});
    answerNextPsWith({});
    answerNextPsWith({ killed: true });
    await expect(startOfAfterAFewLooks(PID)).rejects.toThrow(
      new Error(`The processes of the machine could not be listed: ${CUT}`),
    );
    expect(execFile).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("is told gone at the first look that says so", async () => {
    answerNextPsWith({ failure: NOT_THERE });
    expect(await startOfAfterAFewLooks(PID)).toBeUndefined();
    expect(execFile).toHaveBeenCalledOnce();
  });
});
