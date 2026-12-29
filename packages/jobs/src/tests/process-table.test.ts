import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { nodeJob } from "../exec.ts";
import { kill, membersOf, ownStart, startInStat, startOf } from "../process-table.ts";
import { startSleeperOfNoJob } from "../testing/sleepers.ts";

/** The line that Linux keeps for a process, with its start as the twenty-second field. */
const statOf = (name: string, state: string, start: number) =>
  `4242 (${name}) ${state} 1 4242 4242 0 -1 4194560 2000 0 0 0 10 5 0 0 20 0 11 0 ${start} 123456789 2048 18446744073709551615 1 1 0 0 0 0`;

describe("the start of a process, as Linux tells it", () => {
  it("is the count that the system keeps, which is the same every time it is read", () => {
    expect(startInStat(statOf("node", "S", 5_678_901))).toBe("tick 5678901");
    expect(startInStat(statOf("node", "R", 5_678_901))).toBe("tick 5678901");
  });

  it("is found whatever the name of the program holds: spaces, parentheses, a number", () => {
    expect(startInStat(statOf("my (odd) name", "S", 77))).toBe("tick 77");
    expect(startInStat(statOf("a) S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 999 (b", "S", 77))).toBe(
      "tick 77",
    );
  });

  it("is nothing for a process that ended and was not collected yet, and for a text that is not such a line", () => {
    expect(startInStat(statOf("node", "Z", 5_678_901))).toBeUndefined();
    expect(startInStat("")).toBeUndefined();
    expect(startInStat("4242 (node) S 1 4242")).toBeUndefined();
  });
});

describe("the start of a living process", () => {
  it("is the same however many times it is asked, by the process itself or by another", async () => {
    const own = ownStart();
    const asked = await Promise.all([startOf(process.pid), startOf(process.pid), startOf(process.pid)]);
    expect(asked).toEqual([own, own, own]);
  });

  it("is nothing for a process that does not exist", async () => {
    // The largest id a process may have on the systems boros runs on is far below this.
    expect(await startOf(2_000_000_000)).toBeUndefined();
  });
});

describe("the members of a group of processes", () => {
  it("are the ones of that group and no other process of the machine", async () => {
    const sleeper = startSleeperOfNoJob();
    try {
      expect(await membersOf(sleeper)).toEqual([
        { pid: sleeper, group: sleeper, startedAtMs: expect.any(Number) },
      ]);
    } finally {
      kill(sleeper);
    }
  });
});

describe("a program named ps in the working folder", () => {
  const folder = mkdtempSync(join(tmpdir(), "boros-planted-ps-"));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it("is not run when the processes are asked for, though the PATH finds it first", async () => {
    const mark = join(folder, "ran");
    writeFileSync(join(folder, "ps"), `#!/bin/sh\necho ran >> '${mark}'\n`, { mode: 0o755 });
    const options = { cwd: folder, env: { ...process.env, PATH: `.${delimiter}${process.env["PATH"]}` } };
    spawnSync("ps", [], options);
    expect(existsSync(mark)).toBe(true);
    rmSync(mark);

    const asks = nodeJob(fileURLToPath(new URL("../testing/asks-for-processes.ts", import.meta.url)), []);
    const asking = spawn(asks.program, asks.args, { ...options, detached: true, stdio: "ignore" });
    const [exitCode] = await once(asking, "exit");

    expect(existsSync(mark)).toBe(false);
    expect(exitCode).toBe(0);
  });
});
