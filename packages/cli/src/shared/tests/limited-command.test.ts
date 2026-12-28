import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurnOfTheLoop } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { writeShellProgram } from "../../testing/programs.ts";
import { type LimitedCommand, runProgramWithinTimeLimit } from "../limited-command.ts";

const LONGER_THAN_ANY_TEST_MS = 600_000;
const TIME_TO_CLEAR_MS = 5_000;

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

const WAYS_TO_END = [
  { way: "limit", ended: "was ended at its time limit of 600000 ms." },
  { way: "stop", ended: "was stopped." },
] as const;

function startProgramEndedByHand(program: string, others: Partial<LimitedCommand>) {
  const limit = new AbortController();
  const stop = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
  const running = runProgramWithinTimeLimit(commandOf(program, { folder, stop: stop.signal, ...others }));
  return { limit, stop, running };
}

function hasWritten(name: string): boolean {
  return existsSync(join(folder, name));
}

describe("a program that may be given time to clear what it made", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(WAYS_TO_END)(
    "has cleared when the answer comes, and did not succeed though it exits with 0: $way",
    async ({ way, ended }) => {
      const program = writeShellProgram(
        folder,
        "clearing",
        "sleep 60 &\ntrap 'echo clearing; : > cleared; exit 0' TERM\n: > under-way\nwait",
      );

      const started = startProgramEndedByHand(program, { timeToClearMs: TIME_TO_CLEAR_MS });
      await waitOnTheClockUntil(() => hasWritten("under-way"));
      started[way].abort();

      expect(await started.running).toEqual({ succeeded: false, output: `clearing\n${program} ${ended}` });
      expect(hasWritten("cleared")).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("leaves a program the children it needs to clear up", async () => {
    const program = writeShellProgram(
      folder,
      "with-child",
      ": > hold\n(while [ -e hold ]; do sleep 0.01; done; : > child-finished) &\nchild=$!\n" +
        "trap 'rm hold; wait $child; exit 3' TERM\n: > under-way\nwait",
    );

    const { stop, running } = startProgramEndedByHand(program, { timeToClearMs: TIME_TO_CLEAR_MS });
    await waitOnTheClockUntil(() => hasWritten("under-way"));
    stop.abort();

    expect(await running).toEqual({ succeeded: false, output: `${program} was stopped.` });
    expect(hasWritten("child-finished")).toBe(true);
  });

  it("says the time limit when it is told to stop while it clears after that limit", async () => {
    const program = writeShellProgram(
      folder,
      "slow-to-clear",
      "trap ': > clearing; while [ -e clearing ]; do sleep 0.01; done; exit 0' TERM\n: > under-way\n" +
        "while [ -e under-way ]; do sleep 0.01; done",
    );

    const { limit, stop, running } = startProgramEndedByHand(program, { timeToClearMs: TIME_TO_CLEAR_MS });
    await waitOnTheClockUntil(() => hasWritten("under-way"));
    limit.abort();
    await waitOnTheClockUntil(() => hasWritten("clearing"));
    stop.abort();
    rmSync(join(folder, "clearing"));

    expect(await running).toEqual({
      succeeded: false,
      output: `${program} was ended at its time limit of 600000 ms.`,
    });
  });

  it("is killed when it is still there after its time to clear, and not before", async () => {
    const program = writeShellProgram(
      folder,
      "deaf",
      "trap ': > heard' TERM\n: > under-way\nwhile [ -e under-way ]; do sleep 0.01; done",
    );
    const kill = vi.spyOn(process, "kill");

    const { stop, running } = startProgramEndedByHand(program, { timeToClearMs: TIME_TO_CLEAR_MS });
    await waitOnTheClockUntil(() => hasWritten("under-way"));
    stop.abort();
    await waitOnTheClockUntil(() => hasWritten("heard"));
    vi.advanceTimersByTime(TIME_TO_CLEAR_MS - 1);
    expect(kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(await running).toEqual({ succeeded: false, output: `${program} was stopped.` });
  });

  it("succeeded when it had ended by itself before the stop, though its output was still open", async () => {
    writeFileSync(join(folder, "hold"), "");
    const leaveOneWritingInAnotherGroup = `
      const writing = ["-c", "while [ -e hold ]; do sleep 0.01; done; echo later"];
      require("node:child_process").spawn("/bin/sh", writing, { detached: true, stdio: "inherit" }).unref();
    `;
    const kill = vi.spyOn(process, "kill");

    const { stop, running } = startProgramEndedByHand(process.execPath, {
      args: ["-e", leaveOneWritingInAnotherGroup],
      timeToClearMs: TIME_TO_CLEAR_MS,
    });
    await waitOnTheClockUntil(() => kill.mock.calls.length > 0);
    stop.abort();
    expect(vi.getTimerCount()).toBe(0);
    rmSync(join(folder, "hold"));

    expect(await running).toEqual({ succeeded: true, output: "later" });
  });

  it.each(WAYS_TO_END)("gets no SIGTERM when it was given no such time: $way", async ({ way, ended }) => {
    const program = writeShellProgram(
      folder,
      "given-none",
      "trap ': > heard; exit 0' TERM\n: > under-way\nwhile [ -e under-way ]; do sleep 0.01; done",
    );

    const started = startProgramEndedByHand(program, {});
    await waitOnTheClockUntil(() => hasWritten("under-way"));
    started[way].abort();

    expect(await started.running).toEqual({ succeeded: false, output: `${program} ${ended}` });
    expect(hasWritten("heard")).toBe(false);
  });
});
