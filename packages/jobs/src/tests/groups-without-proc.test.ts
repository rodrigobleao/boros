import { beforeEach, describe, expect, it, vi } from "vitest";
import { listMembersOfEveryGroup, membersOf } from "../process-table.ts";

const execFile = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", async (actual) => ({
  ...(await actual<object>()),
  execFile,
}));

const ROWS = `
  4242  4200 S    Thu Dec 24 10:00:00 2026
  4243  4200 Z    Thu Dec 24 10:00:01 2026
 14244 14244 Ss+  Thu Dec 24 10:00:02 2026
`;

const FIRST = { pid: 4242, group: 4200, startedAtMs: Date.parse("Thu Dec 24 10:00:00 2026") };
const SECOND = { pid: 14_244, group: 14_244, startedAtMs: Date.parse("Thu Dec 24 10:00:02 2026") };

type Answer = (error: Error | null, rows: string) => void;

beforeEach(() => {
  execFile.mockReset();
  execFile.mockImplementation((_program: string, _args: string[], _options: object, answer: Answer) =>
    answer(null, ROWS),
  );
});

describe("the members of the groups of processes of the machine", () => {
  it("are every living process with its group and its start, from one list", async () => {
    expect(await listMembersOfEveryGroup()).toEqual([FIRST, SECOND]);
    expect(execFile).toHaveBeenCalledExactlyOnceWith(
      "/bin/ps",
      ["-A", "-o", "pid=,pgid=,stat=,lstart="],
      expect.objectContaining({ env: expect.objectContaining({ LC_ALL: "C" }) }),
      expect.any(Function),
    );
  });

  it("are only the ones of a group when one is asked for", async () => {
    expect(await membersOf(4200)).toEqual([FIRST]);
    expect(await membersOf(4242)).toEqual([]);
  });
});
