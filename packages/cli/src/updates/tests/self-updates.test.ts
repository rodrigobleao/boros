import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { recordStartOfBoros } from "@boros/application";
import { CommitIdSchema, InstantSchema } from "@boros/kernel";
import { gitOutput } from "@boros/workspace-git";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import {
  type FakePrograms,
  openUpdateBench,
  putFileAt,
  type UpdateBench,
} from "../../testing/update-bench.ts";
import {
  FOLLOWED_TRUNK_LOOK_EVERY_MS,
  followTrunkWhileServing,
  RUNTIME_OF_THIS_BOROS,
  SelfUpdates,
} from "../self-updates.ts";

const NOW = InstantSchema.parse(1_000);
const UNRELATED = CommitIdSchema.parse("a".repeat(40));
const SUBJECT = "the trunk that this boros follows";
const NO_FLAGS = { doctorFlags: [], rehearsalFlags: [] };
const describeUnknownCommitOfRuntime = (folder: string) =>
  `The trunk of the project shop is not followed: it is not known which commit the runtime ${folder} is at.`;

let bench: UpdateBench;
beforeEach(async () => {
  bench = await openUpdateBench();
});
afterEach(() => {
  vi.useRealTimers();
  bench.remove();
});

function readTextOfCopy(): string {
  return readFileSync(join(bench.copy, "said.txt"), "utf8");
}

function namesOfCalledPrograms(): string[] {
  return bench.callsOfPrograms().map((call) => call.slice(0, call.indexOf(" in ")));
}

describe("the runtime of this boros", () => {
  it("is the top folder of the checkout, with its programs and the time each stage may take", () => {
    expect(RUNTIME_OF_THIS_BOROS).toEqual({
      folder: realpathSync(join(import.meta.dirname, "..", "..", "..", "..", "..")),
      git: "git",
      pnpm: "pnpm",
      node: process.execPath,
      timeoutsMs: { take: 300_000, install: 900_000, doctor: 300_000, rehearsal: 3_600_000 },
    });
  });

  it("is the one that is followed when no other is given", async () => {
    const { store, troubles, policy, project, dataDir } = bench;
    const app = { store, troubles, policy, clock: { now: () => NOW } };
    const updates = new SelfUpdates(app, { project, running: undefined, dataDir, ...NO_FLAGS });

    const refusal = new Error(describeUnknownCommitOfRuntime(RUNTIME_OF_THIS_BOROS.folder));
    await expect(updates.lookAtFollowedTrunk(new AbortController().signal)).rejects.toThrow(refusal);
  });
});

describe("a look at the followed trunk that tries nothing", () => {
  it("is one that finds the commit that runs", async () => {
    await bench.look();

    expect(bench.callsOfPrograms()).toEqual([]);
    expect(await bench.records()).toEqual([]);
    expect(existsSync(bench.copy)).toBe(false);
  });

  it("is one of a trunk without the commit that runs, which is refused once", async () => {
    const tried = await bench.commitToTrunk("new\n");
    await bench.look({ running: UNRELATED });
    await bench.look({ running: UNRELATED });

    expect(await bench.records()).toEqual([
      {
        kind: "updateRefused",
        running: UNRELATED,
        tried,
        stage: "take",
        said: `The trunk main of the project shop does not hold the commit that runs, ${UNRELATED}.`,
        at: NOW,
      },
    ]);
    expect(bench.callsOfPrograms()).toEqual([]);
  });

  it("is one of a trunk that was moved back behind the commit that runs", async () => {
    const { repository, running: older } = bench;
    const newer = await bench.commitToTrunk("new\n");
    await gitOutput(repository, ["update-ref", "refs/heads/main", older]);

    await bench.look({ running: newer });

    expect(await bench.records()).toMatchObject([{ running: newer, tried: older, stage: "take" }]);
    expect(bench.callsOfPrograms()).toEqual([]);
  });
});

describe("a commit of the followed trunk that is prepared", () => {
  it("is cloned, checked out, installed, looked at by its own doctor and rehearsed, in the copy beside the runtime", async () => {
    const { copy, repository, mark } = bench;
    const before = bench.filesOfRuntime();
    const tried = await bench.commitToTrunk("new\n");

    await bench.look({ doctorFlags: ["--project", "/a project.json", "--listen", "[::1]:80"] });

    expect(bench.callsOfPrograms()).toEqual([
      `git in ${realpathSync(process.cwd())}: <clone> <${repository}> <${copy}>`,
      `git in ${copy}: <checkout> <${tried}>`,
      `pnpm in ${copy}: <install> <--frozen-lockfile>`,
      `node in ${realpathSync(process.cwd())}: <${copy}/packages/cli/bin/boros.mjs> <doctor> <--project> </a project.json> <--listen> <[::1]:80>`,
      `node in ${realpathSync(process.cwd())}: <${copy}/packages/cli/bin/boros.mjs> <doctor> <--rehearse> <--json>`,
    ]);
    expect(readFileSync(mark, "utf8")).toBe(tried);
    expect(readTextOfCopy()).toBe("new\n");
    expect(await bench.records()).toEqual([]);
    expect(bench.filesOfRuntime()).toEqual(before);
  });

  it("is not prepared again by a later look", async () => {
    await bench.commitToTrunk("new\n");
    await bench.look();
    const calls = bench.callsOfPrograms();

    await bench.look();

    expect(bench.callsOfPrograms()).toEqual(calls);
  });

  it("gives its place to a newer commit", async () => {
    await bench.commitToTrunk("new\n");
    await bench.look();
    const newer = await bench.commitToTrunk("newer\n");

    await bench.look();

    expect(readFileSync(bench.mark, "utf8")).toBe(newer);
    expect(readTextOfCopy()).toBe("newer\n");
  });

  it("is the one of the branch, also when a tag of the same name is on another commit", async () => {
    const { repository, running } = bench;
    const tried = await bench.commitToTrunk("released\n", "release");
    await gitOutput(repository, ["tag", "release", running]);

    await bench.look({ project: { ...bench.project, trunk: "release" } });

    expect(readFileSync(bench.mark, "utf8")).toBe(tried);
    expect(readTextOfCopy()).toBe("released\n");
  });

  it.each<[string, () => void]>([
    ["a plain file", () => writeFileSync(bench.copy, "left")],
    ["a copy with no mark", () => putFileAt(join(bench.copy, ".git"), "HEAD", "left")],
    [
      "a copy marked with another commit",
      () => putFileAt(join(bench.copy, ".git"), "boros-ready", UNRELATED),
    ],
    ["a folder where the mark should be", () => mkdirSync(bench.mark, { recursive: true })],
  ])("takes the place of %s", async (_what, putAtPlaceOfCopy) => {
    const tried = await bench.commitToTrunk("new\n");
    putAtPlaceOfCopy();

    await bench.look();

    expect(readFileSync(bench.mark, "utf8")).toBe(tried);
    expect(readTextOfCopy()).toBe("new\n");
    expect(await bench.records()).toEqual([]);
  });

  it("is not prepared while the mark of the copy cannot be read, and the look says why", async () => {
    await bench.commitToTrunk("new\n");
    mkdirSync(join(bench.copy, ".git"), { recursive: true });
    symlinkSync(bench.mark, bench.mark);

    await expect(bench.look()).rejects.toThrow("ELOOP");

    expect(bench.callsOfPrograms()).toEqual([]);
  });
});

describe("a commit of the followed trunk that is refused", () => {
  it.each<["take" | "install" | "doctor", keyof FakePrograms, string[]]>([
    ["take", "git", ["git"]],
    ["install", "pnpm", ["git", "git", "pnpm"]],
    ["doctor", "node", ["git", "git", "pnpm", "node"]],
  ])(
    "at %s is recorded with what was said, leaves no copy and is not tried again",
    async (stage, program, called) => {
      const { store, running, runtime, copy } = bench;
      await recordStartOfBoros({ store }, { version: "0.5.0", commit: running, at: NOW });
      const before = bench.filesOfRuntime();
      const tried = await bench.commitToTrunk("new\n");
      bench.writePrograms({ [program]: "echo looking\necho broken >&2\nexit 3" });

      await bench.look();
      await bench.look();

      const said = `broken\nlooking\n${runtime[program]} ended with 3.`;
      expect(await bench.records()).toEqual([
        { kind: "started", version: "0.5.0", commit: running, at: NOW },
        { kind: "updateRefused", running, tried, stage, said, at: NOW },
      ]);
      expect(existsSync(copy)).toBe(false);
      expect(bench.filesOfRuntime()).toEqual(before);
      expect(namesOfCalledPrograms()).toEqual(called);
    },
  );

  it.each<["take" | "install" | "doctor", keyof FakePrograms]>([
    ["take", "git"],
    ["install", "pnpm"],
    ["doctor", "node"],
  ])("at the time limit of %s says that limit", async (stage, program) => {
    await bench.commitToTrunk("new\n");
    bench.writePrograms({ [program]: "sleep 60" });

    await bench.look({}, { [stage]: 50 });

    const said = `${bench.runtime[program]} was ended at its time limit of 50 ms.`;
    expect(await bench.records()).toMatchObject([{ stage, said }]);
  });

  it("does not keep a newer commit from being tried", async () => {
    await bench.commitToTrunk("new\n");
    bench.writePrograms({ pnpm: "exit 1" });
    await bench.look();
    bench.writePrograms({});
    const newer = await bench.commitToTrunk("newer\n");

    await bench.look();

    expect(readFileSync(bench.mark, "utf8")).toBe(newer);
    expect(await bench.records()).toHaveLength(1);
  });
});

describe("the looks at the followed trunk at a pace", () => {
  it("are a minute apart when boros serves", () => {
    expect(FOLLOWED_TRUNK_LOOK_EVERY_MS).toBe(60_000);
  });

  it("tell at each look, and at no other moment, that the commit that runs is not known", async () => {
    await bench.commitToTrunk("new\n");
    const { store, troubles, policy, project, dataDir, runtime } = bench;
    const app = { store, troubles, policy, clock: { now: () => NOW } };
    const followed = { project, ...NO_FLAGS, runtime, everyMs: 1_000 };
    const trouble = { about: SUBJECT, wrong: [describeUnknownCommitOfRuntime(runtime.folder)] };
    vi.useFakeTimers();
    const served = { running: undefined, dataDir };
    const looks = followTrunkWhileServing(app, served, followed).startLooks(() => {});
    await vi.advanceTimersByTimeAsync(999);
    expect(troubles.told).toEqual([trouble]);

    await vi.advanceTimersByTimeAsync(1);
    expect(troubles.told).toEqual([trouble, trouble]);
    await looks.stop();
    expect(bench.callsOfPrograms()).toEqual([]);
    expect(await bench.records()).toEqual([]);
  });

  it("tell that all is well after a commit is refused, which is told under a subject of its own", async () => {
    await bench.commitToTrunk("new\n");
    bench.writePrograms({ pnpm: "exit 1" });
    const looks = bench.updates().every(FOLLOWED_TRUNK_LOOK_EVERY_MS, () => {});
    await waitOnTheClockUntil(() => bench.troubles.told.length > 1);
    await looks.stop();
    const refused = { about: "the commits that this boros refused to move to", wrong: [expect.any(String)] };
    expect(bench.troubles.told).toEqual([refused, { about: SUBJECT, wrong: [] }]);
    expect(await bench.records()).toHaveLength(1);
  });

  it("end the program under way when they are stopped, and the commit is prepared by the next boros", async () => {
    const tried = await bench.commitToTrunk("new\n");
    const underWay = join(bench.root, "under-way");
    bench.writePrograms({
      pnpm: `echo $$ > '${underWay}.part'\nmv '${underWay}.part' '${underWay}'\nsleep 60`,
    });
    const looks = bench.updates().every(FOLLOWED_TRUNK_LOOK_EVERY_MS, () => {});
    await waitOnTheClockUntil(() => existsSync(underWay));
    await looks.stop();

    const installing = Number(readFileSync(underWay, "utf8"));
    expect(() => process.kill(installing, 0)).toThrow("ESRCH");
    expect(await bench.records()).toEqual([]);
    expect(bench.troubles.told).toEqual([]);
    expect(namesOfCalledPrograms()).toEqual(["git", "git", "pnpm"]);
    expect(existsSync(bench.mark)).toBe(false);

    bench.writePrograms({});
    await bench.look();
    expect(readFileSync(bench.mark, "utf8")).toBe(tried);
  });
});
