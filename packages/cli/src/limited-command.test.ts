import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurnOfTheLoop } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type LimitedCommand, runProgramWithinTimeLimit } from "./limited-command.ts";
import { waitOnTheClockUntil } from "./testing/clock-wait.ts";
import { writeShellProgram } from "./testing/programs.ts";

const LONGER_THAN_ANY_TEST_MS = 600_000;

let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "boros-limited-")));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

function commandOf(program: string, others: Partial<LimitedCommand> = {}): LimitedCommand {
  const stop = new AbortController().signal;
  return { program, args: [], timeoutMs: LONGER_THAN_ANY_TEST_MS, stop, ...others };
}

describe("a program run with a time limit", () => {
  it("answers success with its error output and then its standard output", async () => {
    const program = writeShellProgram(folder, "speak", 'echo "said $1 and $2"\necho warned >&2');

    expect(await runProgramWithinTimeLimit(commandOf(program, { args: ["one", "two words"] }))).toEqual({
      succeeded: true,
      output: "warned\nsaid one and two words",
    });
  });

  it("runs in the folder it is given, and in the one of boros when it is given none", async () => {
    const program = writeShellProgram(folder, "where", "pwd -P");

    expect(await runProgramWithinTimeLimit(commandOf(program, { folder }))).toEqual({
      succeeded: true,
      output: folder,
    });
    expect(await runProgramWithinTimeLimit(commandOf(program))).toEqual({
      succeeded: true,
      output: realpathSync(process.cwd()),
    });
  });

  it("gives back whole what is written in pieces, also a character split across two writes", async () => {
    const program = writeShellProgram(
      folder,
      "pieces",
      "printf 'caf\\303'\n: > half\nwhile [ ! -e go ]; do sleep 0.01; done\nprintf '\\251 com p'\nprintf '\\303\\243o'",
    );

    const running = runProgramWithinTimeLimit(commandOf(program, { folder }));
    await waitOnTheClockUntil(() => existsSync(join(folder, "half")));
    await nextTurnOfTheLoop();
    await nextTurnOfTheLoop();
    writeFileSync(join(folder, "go"), "");

    expect(await running).toEqual({ succeeded: true, output: "café com pão" });
  });

  it("ends at once a program that reads its input, which is empty", async () => {
    expect(await runProgramWithinTimeLimit(commandOf("cat"))).toEqual({ succeeded: true, output: "" });
  });

  it("gives a program neither a terminal nor an open pipe as its input", async () => {
    const program = writeShellProgram(folder, "input", "[ -c /dev/stdin ] && [ ! -t 0 ]");

    expect(await runProgramWithinTimeLimit(commandOf(program))).toEqual({ succeeded: true, output: "" });
  });

  it("names the code of a program that failed, on a line after what it printed", async () => {
    const program = writeShellProgram(folder, "refuse", "printf working\nprintf broken >&2\nexit 3");

    expect(await runProgramWithinTimeLimit(commandOf(program))).toEqual({
      succeeded: false,
      output: `broken\nworking\n${program} ended with 3.`,
    });
  });

  it("names the signal that ended a program when boros did not send it", async () => {
    const program = writeShellProgram(folder, "fall", "kill -KILL $$");

    expect(await runProgramWithinTimeLimit(commandOf(program))).toEqual({
      succeeded: false,
      output: `${program} ended with SIGKILL.`,
    });
  });

  it("ends a program at its limit, with the programs it started, and says the limit", async () => {
    const program = writeShellProgram(folder, "sleepy", "sleep 60\necho woke");

    expect(await runProgramWithinTimeLimit(commandOf(program, { timeoutMs: 50 }))).toEqual({
      succeeded: false,
      output: `${program} was ended at its time limit of 50 ms.`,
    });
  });

  it("ends what a program left running when it ended", async () => {
    const program = writeShellProgram(folder, "leaving", "sleep 60 &\necho left");

    expect(await runProgramWithinTimeLimit(commandOf(program))).toEqual({ succeeded: true, output: "left" });
  });

  it("ends a program when it is told to stop, keeps what it printed and says so", async () => {
    const program = writeShellProgram(folder, "stopped", "echo begun\n: > under-way\nsleep 60\necho woke");
    const stopping = new AbortController();

    const running = runProgramWithinTimeLimit(commandOf(program, { folder, stop: stopping.signal }));
    await waitOnTheClockUntil(() => existsSync(join(folder, "under-way")));
    stopping.abort();

    expect(await running).toEqual({ succeeded: false, output: `begun\n${program} was stopped.` });
  });

  it("does not start a program after it was told to stop", async () => {
    const program = writeShellProgram(folder, "late", ": > started");

    expect(
      await runProgramWithinTimeLimit(commandOf(program, { folder, stop: AbortSignal.abort() })),
    ).toEqual({ succeeded: false, output: `${program} was stopped.` });
    expect(existsSync(join(folder, "started"))).toBe(false);
  });

  it("ends nothing when the stop comes after the program ended", async () => {
    const stopping = new AbortController();
    await runProgramWithinTimeLimit(commandOf("true", { stop: stopping.signal }));
    const kill = vi.spyOn(process, "kill");

    stopping.abort();

    expect(kill).not.toHaveBeenCalled();
  });

  it("names a program that could not be started, also when its folder is a file", async () => {
    const missing = join(folder, "missing");
    const file = writeShellProgram(folder, "file", "exit 0");

    expect(await runProgramWithinTimeLimit(commandOf(missing))).toEqual({
      succeeded: false,
      output: `${missing} could not be started: Error: spawn ${missing} ENOENT.`,
    });
    const inFile = await runProgramWithinTimeLimit(commandOf("true", { folder: file }));
    expect(inFile.succeeded).toBe(false);
    expect(inFile.output).toMatch(/^true could not be started: .+\.$/);
  });
});
