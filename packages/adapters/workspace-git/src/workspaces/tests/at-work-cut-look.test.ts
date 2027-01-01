import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AT_WORK, gone, locked, onRecord } from "../../testing/left-at-work.ts";
import { listLooksAsked, type PlayedLook, playNextLooks } from "../../testing/played-ps.ts";
import { madeReady, Readied } from "../at-work.ts";

vi.mock("node:child_process", async (actual) => ({
  ...(await actual<object>()),
  execFile: (await import("../../testing/played-ps.ts")).execFile,
}));

const SHORT_LIMIT_MS = 100;

const SAYS_GIT: PlayedLook = { words: "echo git" };
const SAYS_NO_SUCH_PROCESS: PlayedLook = { words: "exit 1" };

let place: string;
let left: ChildProcess;
let endOfLeft: Promise<unknown>;
let record: string;
let indexLock: string;
let locks: string[];
let waited: number[];
let readied: Readied;

const sentSignals = vi.spyOn(process, "kill");

beforeEach(async () => {
  place = mkdtempSync(join(tmpdir(), "boros-at-work-cut-look-"));
  mkdirSync(join(place, AT_WORK));
  left = spawn("sleep", ["600"], { stdio: "ignore" });
  endOfLeft = once(left, "exit");
  await once(left, "spawn");
  record = onRecord(place, left, await gone());
  indexLock = join(place, "index.lock");
  locks = locked([indexLock, join(place, "refs", "boros", "reviewed", "one.lock")]);
  waited = [];
  readied = new Readied();
  sentSignals.mockClear();
});

afterEach(() => {
  left.kill("SIGKILL");
  rmSync(place, { recursive: true, force: true });
});

function orderPlaceReady(): Promise<void> {
  const pause = async (ms: number) => {
    waited.push(ms);
  };
  return readied.once(place, () => madeReady(place, [indexLock], { pausesMs: [20, 100], pause }));
}

const listSignalsSent = () => sentSignals.mock.calls.filter(([, signal]) => signal !== 0);
const listFilesLeft = () => [record, ...locks].filter((file) => existsSync(file));

async function expectOrderFailsForCutLook(): Promise<void> {
  const cut = `boros could not tell whether a git that an earlier boros left at work in ${place} is still there: process ${left.pid}. ps was cut by its limit of 5000 ms.`;
  await expect(orderPlaceReady()).rejects.toThrow(new Error(cut));
  expect(listFilesLeft()).toEqual([record, ...locks]);
}

function endWhileThisProcessIsBusy(printed: string, exitCode: number): PlayedLook {
  const lastAct = join(place, "last-act-of-ps");
  const words = `printf '${printed}'; : > '${lastAct}'; exit ${exitCode}`;
  return { words, limitMs: SHORT_LIMIT_MS, holdUntilLastAct: lastAct };
}

const outlastLimit = (words: string): PlayedLook => ({ words, limitMs: SHORT_LIMIT_MS });

const CUT_LOOKS: [string, () => PlayedLook][] = [
  ["printed git and ended with 0 while boros was busy", () => endWhileThisProcessIsBusy("git\\n", 0)],
  ["printed part of a name and ended with 0 while boros was busy", () => endWhileThisProcessIsBusy("gi", 0)],
  ["printed nothing and ended with 1 while boros was busy", () => endWhileThisProcessIsBusy("", 1)],
  ["printed nothing and did not end", () => outlastLimit("exec sleep 600")],
  ["printed git and did not end", () => outlastLimit("echo git; exec sleep 600")],
  [
    "ended with 0 once it was told to end",
    () => outlastLimit("trap 'exit 0' TERM; while :; do sleep 0.05; done"),
  ],
  [
    "ended with 1 once it was told to end",
    () => outlastLimit("trap 'exit 1' TERM; while :; do sleep 0.05; done"),
  ],
];

describe("a look at a git left at work that its time limit cut", () => {
  it.each(CUT_LOOKS)("fails the order before anything is ended when ps %s", async (_what, playCutLook) => {
    playNextLooks([playCutLook()]);
    await expectOrderFailsForCutLook();
    expect(listSignalsSent()).toEqual([]);
    expect(waited).toEqual([]);
  });

  it.each(CUT_LOOKS)("does not say that an ended git is gone when ps %s", async (_what, playCutLook) => {
    playNextLooks([SAYS_GIT, playCutLook()]);
    await expectOrderFailsForCutLook();
    expect(listSignalsSent()).toEqual([[left.pid, "SIGKILL"]]);
    expect(waited).toEqual([20]);
  });

  it("is made again by the next order, which ends the git and removes the locks", async () => {
    playNextLooks([endWhileThisProcessIsBusy("git\\n", 0)]);
    await expectOrderFailsForCutLook();

    playNextLooks([SAYS_GIT, SAYS_NO_SUCH_PROCESS]);
    await orderPlaceReady();
    expect(listSignalsSent()).toEqual([[left.pid, "SIGKILL"]]);
    expect(listFilesLeft()).toEqual([]);
  });

  it("is made again by the next order when the git was told to end before the cut", async () => {
    playNextLooks([SAYS_GIT, outlastLimit("exec sleep 600")]);
    await expectOrderFailsForCutLook();

    playNextLooks([SAYS_NO_SUCH_PROCESS]);
    await orderPlaceReady();
    expect(listSignalsSent()).toEqual([[left.pid, "SIGKILL"]]);
    expect(listFilesLeft()).toEqual([]);
  });
});

describe("a look at a git left at work that answers in time", () => {
  it.each(["git", "/usr/bin/git"])("ends the process that ps names %s", async (name) => {
    playNextLooks([{ words: `echo ${name}` }, SAYS_NO_SUCH_PROCESS]);
    await orderPlaceReady();
    expect(await endOfLeft).toEqual([null, "SIGKILL"]);
    expect(waited).toEqual([20]);
    expect(listFilesLeft()).toEqual([]);
  });

  it.each<[string, PlayedLook]>([
    ["names another program", { words: "echo /usr/bin/legit" }],
    ["says nothing and ends with 1", SAYS_NO_SUCH_PROCESS],
    ["could not be started", { words: "", program: "/nowhere/ps" }],
  ])("ends nothing and removes the locks when ps %s", async (_what, look) => {
    playNextLooks([look]);
    await orderPlaceReady();
    expect(listSignalsSent()).toEqual([]);
    expect(listFilesLeft()).toEqual([]);
  });

  it("fails the order when ps still names git after every wait", async () => {
    playNextLooks([SAYS_GIT, SAYS_GIT, SAYS_GIT]);
    await expect(orderPlaceReady()).rejects.toThrow(
      new Error(
        `A git that an earlier boros left at work in ${place} could not be ended: process ${left.pid}.`,
      ),
    );
    expect(waited).toEqual([20, 100]);
    expect(listFilesLeft()).toEqual([record, ...locks]);
  });

  it("asks ps for the name of that process alone, and gives it 5 seconds", async () => {
    playNextLooks([SAYS_NO_SUCH_PROCESS]);
    await orderPlaceReady();
    const args = ["-o", "comm=", "-p", `${left.pid}`];
    expect(listLooksAsked()).toEqual([{ args, options: { timeout: 5_000 } }]);
  });
});
