import { describe, expect, it } from "vitest";
import {
  livingProcessesInPsRows,
  livingProcessInStat,
  markedProcessesInPsRows,
  marksInEnviron,
} from "../process-rows.ts";

const MARK = "0b6f3c1e-7d52-4a90-9c1e-3f1d2a5b6c7d";
const OUTER = "9a8b7c6d-1111-4222-8333-444455556666";

describe("a living process, as its stat file of Linux tells it", () => {
  const afterGroup =
    "4000 0 -1 4194560 2000 0 0 0 10 5 0 0 20 0 11 0 5678901 123456789 2048 18446744073709551615";

  it.each([
    { named: "node", stat: `4242 (node) S 4100 4200 ${afterGroup}` },
    { named: "my (odd) name", stat: `4242 (my (odd) name) R 4100 4200 ${afterGroup}` },
    { named: "a) S 1 2 3 (b", stat: `4242 (a) S 1 2 3 (b) S 4100 4200 ${afterGroup}` },
  ])("has its parent, its group and its start when its program is named $named", ({ stat }) => {
    expect(livingProcessInStat(4242, stat)).toEqual({
      pid: 4242,
      parent: 4100,
      group: 4200,
      startedAt: "tick 5678901",
    });
  });

  it("is nothing when the process ended and was not collected yet, or left no text", () => {
    expect(livingProcessInStat(4242, `4242 (node) Z 4100 4200 ${afterGroup}`)).toBeUndefined();
    expect(livingProcessInStat(4242, "")).toBeUndefined();
  });
});

describe("the marks in an environ file of Linux", () => {
  it("are the ones of the variable, however many it holds", () => {
    expect(marksInEnviron(`PATH=/usr/bin\0BOROS_JOB_MARKS=${OUTER},${MARK}\0HOME=/home/ana\0`)).toEqual([
      OUTER,
      MARK,
    ]);
  });

  it("are none when a value only holds the text of the variable, or the file is empty", () => {
    expect(marksInEnviron(`NOTE=see BOROS_JOB_MARKS=${MARK}\0PATH=/usr/bin\0`)).toEqual([]);
    expect(marksInEnviron("")).toEqual([]);
  });
});

describe("the living processes in the rows of ps", () => {
  it("have their number, parent, group and start, as ps prints it for one process alone", () => {
    const rows = [
      "    1     0     1 Ss   Fri Dec  4 09:08:07 2026    ",
      " 4242  4100  4200 S+   Thu Dec 24 10:00:00 2026    ",
      "",
    ].join("\n");
    expect(livingProcessesInPsRows(rows)).toEqual([
      { pid: 1, parent: 0, group: 1, startedAt: "Fri Dec  4 09:08:07 2026" },
      { pid: 4242, parent: 4100, group: 4200, startedAt: "Thu Dec 24 10:00:00 2026" },
    ]);
  });

  it("leaves out a process that ended and was not collected yet, and a line that is no row", () => {
    const rows = [
      " 4242  4100  4200 Z    Thu Dec 24 10:00:00 2026    <defunct>",
      " 4243  4100  4200 Z+   Thu Dec 24 10:00:00 2026    <defunct>",
      "ps: 4244  4100  4200 S    Thu Dec 24 10:00:00 2026    node",
      " 4245  4100  4200 R    Thu Dec 24 10:00:00 2026    node",
    ].join("\n");
    expect(livingProcessesInPsRows(rows).map(({ pid }) => pid)).toEqual([4245]);
  });
});

describe("the marks of the processes in the rows of ps", () => {
  const rowOf = (command: string, { pid = 4242, started = "Thu Dec 24 10:00:00 2026" } = {}) =>
    ` ${pid}  4100  4200 S    ${started}    ${command}`;

  const marksOf = (command: string, commandAndEnvironment: string) =>
    markedProcessesInPsRows(rowOf(command), rowOf(commandAndEnvironment)).map(({ marks }) => marks);

  it("are read after the arguments, and nothing else of the environment is answered", () => {
    const command = "/Applications/My App (1).app/node -e work";
    const shown = `${command} PATH=/usr/bin SECRET=hush BOROS_JOB_MARKS=${MARK} HOME=/home/ana`;
    expect(markedProcessesInPsRows(rowOf(command), rowOf(shown))).toEqual([
      { pid: 4242, parent: 4100, group: 4200, startedAt: "Thu Dec 24 10:00:00 2026", marks: [MARK] },
    ]);
  });

  it("are both when the process belongs to a job inside another", () => {
    expect(marksOf("node", `node BOROS_JOB_MARKS=${OUTER},${MARK} PATH=/usr/bin`)).toEqual([[OUTER, MARK]]);
  });

  it("are whole, so an id that only starts like another is another", () => {
    expect(marksOf("node", `node BOROS_JOB_MARKS=${MARK}0`)).toEqual([[`${MARK}0`]]);
  });

  it("are none for a process whose arguments hold the text of a mark", () => {
    const command = `grep -r BOROS_JOB_MARKS=${MARK} /tmp`;
    expect(marksOf(command, `${command} PATH=/usr/bin`)).toEqual([[]]);
    expect(marksOf(command, command)).toEqual([[]]);
  });

  it("are none when the process runs another program in the second list", () => {
    expect(marksOf("zsh", `node --title BOROS_JOB_MARKS=${MARK}`)).toEqual([[]]);
    expect(marksOf("node", `nodeBOROS_JOB_MARKS=${MARK}`)).toEqual([[]]);
  });

  it("are none when the second list has no such process, or another with its number", () => {
    const shown = `node BOROS_JOB_MARKS=${MARK}`;
    const none = [expect.objectContaining({ pid: 4242, marks: [] })];
    expect(markedProcessesInPsRows(rowOf("node"), "")).toEqual(none);
    expect(markedProcessesInPsRows(rowOf("node"), rowOf(shown, { pid: 4243 }))).toEqual(none);
    expect(
      markedProcessesInPsRows(rowOf("node"), rowOf(shown, { started: "Thu Dec 24 10:00:01 2026" })),
    ).toEqual(none);
  });
});
