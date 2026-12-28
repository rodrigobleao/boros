import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseTrunkFollowedWhileServing } from "../../commands/followed-project.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { PASSED } from "../../testing/trunk-rehearsals.ts";
import {
  openUpdateBench,
  scriptOfRehearsal,
  scriptThatAnswersFindings,
  type UpdateBench,
} from "../../testing/update-bench.ts";
import { commitOf } from "../commit.ts";
import { FOLLOWED_TRUNK_LOOK_EVERY_MS } from "../self-updates.ts";

const NOW = InstantSchema.parse(1_000);
const LIMIT_ENDED_BY_HAND_MS = 1_234_567;
const SECOND_BEFORE_BOROS_STOP_KILLS_MS = 4_000;

const FAILED = {
  ...PASSED,
  status: "wrong",
  seen: 'The gate "tests" ran on the trunk and failed: it ended with exit code 3.',
  said: "The first lines that it printed:\nFAIL a.test.ts\n1 failed",
  advice: "Read what the command printed.",
};
const TOLD_TO_STOP = {
  ...PASSED,
  status: "warn",
  seen: "The rehearsal was told to stop before its commands ended.",
  advice: "Ask for the rehearsal again.",
};
const GIT_IS_WELL = { name: "git", status: "ok", seen: "git is there." };

let bench: UpdateBench;
beforeEach(async () => {
  bench = await openUpdateBench();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  bench.remove();
});

function rehearseWith(script: string): void {
  bench.writePrograms({ node: scriptOfRehearsal(script) });
}

async function readWhatWasSaid(): Promise<string> {
  const [record, ...others] = await bench.records();
  expect(others).toEqual([]);
  if (record?.kind !== "updateRefused") throw new Error("No refused update was recorded.");
  expect(record.stage).toBe("rehearsal");
  return record.said;
}

describe("a commit whose rehearsal fails", () => {
  it("leaves the runtime as it was and no copy, is recorded once and is never tried again", async () => {
    const { running, runtime, copy } = bench;
    const before = bench.filesOfRuntime();
    const tried = await bench.commitToTrunk("new\n");
    rehearseWith(`${scriptThatAnswersFindings(GIT_IS_WELL, FAILED)}\nexit 1`);
    const stop = new AbortController().signal;
    const updates = bench.updates();

    await updates.lookAtFollowedTrunk(stop);

    const said = `${FAILED.seen}\n${FAILED.said}\n${runtime.node} ended with 1.`;
    const refusal = { kind: "updateRefused", running, tried, stage: "rehearsal", said, at: NOW };
    expect(await bench.records()).toEqual([refusal]);
    expect(existsSync(copy)).toBe(false);
    expect(await updates.takeReadyCopy()).toBeUndefined();
    const calls = bench.callsOfPrograms();
    expect(calls).toHaveLength(5);

    await updates.lookAtFollowedTrunk(stop);
    await bench.updates().lookAtFollowedTrunk(stop);

    expect(bench.callsOfPrograms()).toEqual(calls);
    expect(await bench.records()).toEqual([refusal]);
    expect(bench.filesOfRuntime()).toEqual(before);
  });

  it("is recorded with the name of the gate and its first lines also when the gate printed much", async () => {
    await bench.commitToTrunk("new\n");
    const said = `The first lines that it printed:\nFAIL a.test.ts\n${"x".repeat(1_950)}`;
    rehearseWith(`${scriptThatAnswersFindings({ ...FAILED, said })}\nexit 1`);

    await bench.look();

    expect(await readWhatWasSaid()).toBe(`${FAILED.seen}\n${said}`.slice(0, 2_000));
  });
});

describe("a rehearsal that did not pass", () => {
  it.each<[string, string, string]>([
    ["warns, though the doctor ends with 0", scriptThatAnswersFindings(TOLD_TO_STOP), TOLD_TO_STOP.seen],
    ["answers what cannot be read", "printf 'first\\n%02000d\\n' 0\necho usage: boros", "usage: boros"],
  ])("is a refusal when it %s", async (_what, script, said) => {
    await bench.commitToTrunk("new\n");
    rehearseWith(script);

    await bench.look();

    expect(await readWhatWasSaid()).toBe(said);
    expect(existsSync(bench.copy)).toBe(false);
  });

  it("is a refusal when it could not be started", async () => {
    await bench.commitToTrunk("new\n");
    bench.writePrograms({ node: scriptOfRehearsal("exit 0", 'rm "$0"') });

    await bench.look();

    const { node } = bench.runtime;
    expect(await readWhatWasSaid()).toBe(`${node} could not be started: Error: spawn ${node} ENOENT.`);
  });
});

describe("a rehearsal that passes", () => {
  it.each(["ok", "absent"])(
    "leaves the copy ready only once it ended, and the runtime moves to it: %s",
    async (status) => {
      const { mark, runtime } = bench;
      const tried = await bench.commitToTrunk("new\n");
      const answers = scriptThatAnswersFindings(GIT_IS_WELL, { ...PASSED, status });
      rehearseWith(`[ -e '${mark}' ] && exit 9\necho 'ExperimentalWarning: SQLite' >&2\n${answers}`);
      const updates = bench.updates();

      await updates.lookAtFollowedTrunk(new AbortController().signal);

      expect(await bench.records()).toEqual([]);
      expect(readFileSync(mark, "utf8")).toBe(tried);
      expect(await updates.takeReadyCopy()).toBeDefined();
      expect(commitOf(runtime.folder)).toBe(tried);
    },
  );

  it("was given the followed project alone when boros serves several, and the plain doctor all of them", async () => {
    const shop = ProjectConfigSchema.parse({ ...bench.project, selfUpdate: true });
    const blog = ProjectConfigSchema.parse({ ...bench.project, id: "blog" });
    const given = {
      dataDir: "/data",
      accessFile: "/data/access.yaml",
      projectFiles: ["/blog.json", "/shop.json"],
      policyFile: "/policy.yaml",
      listen: "[::1]:80",
    };
    const followed = chooseTrunkFollowedWhileServing(given, [blog, shop]);
    if (followed === undefined) throw new Error("No trunk is followed.");
    const { doctorFlags, rehearsalFlags } = followed;
    await bench.commitToTrunk("new\n");

    await bench.look({ doctorFlags, rehearsalFlags });

    const startedHere = `node in ${process.cwd()}: <${bench.copy}/packages/cli/bin/boros.mjs> <doctor>`;
    expect(bench.callsOfPrograms().slice(-2)).toEqual([
      `${startedHere} <--data> </data> <--policy> </policy.yaml> <--project> </blog.json> <--project> </shop.json> <--listen> <[::1]:80>`,
      `${startedHere} <--rehearse> <--json> <--data> </data> <--policy> </policy.yaml> <--project> </shop.json> <--listen> <[::1]:80>`,
    ]);
  });
});

describe("a rehearsal under way", () => {
  const isThere = (name: string) => existsSync(join(bench.root, name));

  function rehearseUntilToldToClear(clearing: string): void {
    rehearseWith(
      `cd '${bench.root}'\ntrap '${clearing}' TERM\necho $$ > pid.part && mv pid.part pid\n` +
        "while [ -e pid ]; do sleep 0.01; done",
    );
  }

  it("is told to clear up at its time limit, which is a refusal that says so", async () => {
    await bench.commitToTrunk("new\n");
    const limit = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
      ms === LIMIT_ENDED_BY_HAND_MS ? limit.signal : timeout(ms),
    );
    const answer = JSON.stringify({ canWork: true, findings: [TOLD_TO_STOP] });
    rehearseUntilToldToClear(`: > cleared; echo "${answer.replaceAll('"', '\\"')}"; exit 0`);

    const looking = bench.look({}, { rehearsal: LIMIT_ENDED_BY_HAND_MS });
    await waitOnTheClockUntil(() => isThere("pid"));
    limit.abort();
    await looking;

    expect(isThere("cleared")).toBe(true);
    expect(await readWhatWasSaid()).toBe(
      `${TOLD_TO_STOP.seen}\n${bench.runtime.node} was ended at its time limit of 1234567 ms.`,
    );
    expect(existsSync(bench.copy)).toBe(false);
  });

  it("is told to clear up when boros closes, which is no refusal, and the next boros prepares the commit", async () => {
    const tried = await bench.commitToTrunk("new\n");
    rehearseUntilToldToClear(": > cleared; exit 0");
    const looks = bench.updates().every(FOLLOWED_TRUNK_LOOK_EVERY_MS, () => {});
    await waitOnTheClockUntil(() => isThere("pid"));
    await looks.stop();

    expect(isThere("cleared")).toBe(true);
    expect(await bench.records()).toEqual([]);
    expect(bench.troubles.told).toEqual([]);
    expect(existsSync(bench.mark)).toBe(false);

    bench.writePrograms({});
    await bench.look();
    expect(readFileSync(bench.mark, "utf8")).toBe(tried);
  });

  it("is ended before boros stop kills boros, also when it does not clear up", async () => {
    await bench.commitToTrunk("new\n");
    rehearseUntilToldToClear(": > heard");
    const looks = bench.updates().every(FOLLOWED_TRUNK_LOOK_EVERY_MS, () => {});
    await waitOnTheClockUntil(() => isThere("pid"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const kill = vi.spyOn(process, "kill");
    const stopped = looks.stop();
    await waitOnTheClockUntil(() => isThere("heard"));
    vi.advanceTimersByTime(SECOND_BEFORE_BOROS_STOP_KILLS_MS - 1);
    expect(kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await stopped;

    const rehearsing = Number(readFileSync(join(bench.root, "pid"), "utf8"));
    expect(() => process.kill(rehearsing, 0)).toThrow("ESRCH");
    expect(await bench.records()).toEqual([]);
  });
});
