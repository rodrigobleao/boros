import { beforeEach, describe, expect, it, vi } from "vitest";
import { NoAnswerAboutProcesses } from "../no-answer.ts";
import { listMembersOfEveryGroup, membersOf } from "../process-table.ts";
import { answerNextPsWith, CUT_ANSWERS, execFile, failureOfPs } from "../testing/played-ps.ts";

vi.mock("node:child_process", async (actual) => ({
  ...(await actual<object>()),
  execFile: (await import("../testing/played-ps.ts")).execFile,
}));

const ROWS = `
  4242  4200 S    Thu Dec 24 10:00:00 2026
  4243  4200 Z    Thu Dec 24 10:00:01 2026
 14244 14244 Ss+  Thu Dec 24 10:00:02 2026
`;

const FIRST = { pid: 4242, group: 4200, startedAtMs: Date.parse("Thu Dec 24 10:00:00 2026") };
const SECOND = { pid: 14_244, group: 14_244, startedAtMs: Date.parse("Thu Dec 24 10:00:02 2026") };

beforeEach(() => execFile.mockReset());

describe("the members of the groups of processes of the machine", () => {
  it("are every living process with its group and its start, from one list", async () => {
    answerNextPsWith({ rows: ROWS });
    expect(await listMembersOfEveryGroup()).toEqual([FIRST, SECOND]);
    expect(execFile).toHaveBeenCalledExactlyOnceWith(
      "/bin/ps",
      ["-A", "-o", "pid=,pgid=,stat=,lstart="],
      expect.objectContaining({ env: expect.objectContaining({ LC_ALL: "C" }) }),
      expect.any(Function),
    );
  });

  it("are only the ones of a group when one is asked for", async () => {
    answerNextPsWith({ rows: ROWS });
    expect(await membersOf(4200)).toEqual([FIRST]);
    answerNextPsWith({ rows: ROWS });
    expect(await membersOf(4242)).toEqual([]);
  });

  it.each([
    ...CUT_ANSWERS.map((cut) => ({ ...cut, why: "ps was cut by its limit of 5000 ms" })),
    { how: "with no row", rows: "\n", why: "the list holds no process" },
    { how: "with an exit code", failure: failureOfPs("Command failed", { code: 1 }), why: "Command failed" },
  ])("are not known, and never none, when the list ended $how", async ({ why, ...played }) => {
    const noAnswer = new NoAnswerAboutProcesses(why);
    answerNextPsWith({ rows: ROWS, ...played });
    await expect(listMembersOfEveryGroup()).rejects.toThrow(noAnswer);
    answerNextPsWith({ rows: ROWS, ...played });
    await expect(membersOf(4242)).rejects.toThrow(noAnswer);
  });
});
