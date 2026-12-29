import type { Application } from "@boros/application";
import { handClock, RecordedTroubles } from "@boros/application/testing";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TroublesSaidOnce } from "../../shared/troubles.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { PASSED } from "../../testing/trunk-rehearsals.ts";
import {
  type FakePrograms,
  openUpdateBench,
  scriptOfRehearsal,
  scriptThatAnswersFindings,
  type UpdateBench,
} from "../../testing/update-bench.ts";
import { commitOf } from "../commit.ts";
import { SelfUpdates } from "../self-updates.ts";

const LOOK_EVERY_MS = 10;
const REFUSED = "the commits that this boros refused to move to";
const LOOKS = "the trunk that this boros follows";
const UNRELATED = CommitIdSchema.parse("a".repeat(40));
const FAILED = {
  ...PASSED,
  status: "wrong",
  seen: 'The gate "tests" ran on the trunk and failed: it ended with exit code 3.',
  said: "The first lines that it printed:\n\u001b[31mFAIL\u001b[39m a.test.ts\n1 failed",
};

let bench: UpdateBench;
beforeEach(async () => {
  bench = await openUpdateBench();
});
afterEach(() => {
  vi.restoreAllMocks();
  bench.remove();
});

function rehearseWithFinding(finding: object): void {
  bench.writePrograms({ node: scriptOfRehearsal(`${scriptThatAnswersFindings(finding)}\nexit 1`) });
}

function startBorosTelling(troubles: Application["troubles"]): SelfUpdates {
  const { store, policy, project, running, dataDir, runtime } = bench;
  const followed = { project, running, dataDir, doctorFlags: [], rehearsalFlags: [] };
  return new SelfUpdates({ store, clock: handClock(), troubles, policy }, followed, runtime);
}

async function lookUntilToldAllWell(troubles: RecordedTroubles, times: number): Promise<void> {
  const looks = startBorosTelling(troubles).every(LOOK_EVERY_MS, () => {});
  await waitOnTheClockUntil(() => troubles.told.filter(({ about }) => about === LOOKS).length >= times);
  await looks.stop();
}

function lookOnceWith(updates: SelfUpdates): Promise<void> {
  return updates.lookAtFollowedTrunk(new AbortController().signal);
}

function toldOfRefusedCommits(): readonly string[] {
  expect(bench.troubles.told.every(({ about }) => about === REFUSED)).toBe(true);
  return bench.troubles.told.flatMap(({ wrong }) => wrong);
}

function describeNotUpdated(tried: CommitId, refusal: string, running: CommitId = bench.running): string {
  return `This boros was not updated: commit ${tried.slice(0, 10)} ${refusal}, and ${running.slice(0, 10)} went on running.`;
}

describe("a commit whose rehearsal fails", () => {
  it("leaves the runtime where it was and is told once, over the looks of this boros and of the next", async () => {
    const { running, runtime, troubles } = bench;
    const before = bench.filesOfRuntime();
    const tried = await bench.commitToTrunk("new\n");
    rehearseWithFinding(FAILED);

    await lookUntilToldAllWell(troubles, 3);
    const toldByNextBoros = new RecordedTroubles();
    await lookUntilToldAllWell(toldByNextBoros, 2);

    const trouble =
      `${describeNotUpdated(tried, "was refused by its rehearsal of the gates")} It said: ${FAILED.seen} ` +
      `The first lines that it printed: FAIL a.test.ts 1 failed ${runtime.node} ended with 1.`;
    const [refusal, ...others] = troubles.told;
    expect(refusal).toEqual({ about: REFUSED, wrong: [trouble] });
    for (const told of [...others, ...toldByNextBoros.told])
      expect(told).toEqual({ about: LOOKS, wrong: [] });
    expect(bench.filesOfRuntime()).toEqual(before);
    expect(commitOf(runtime.folder)).toBe(running);
  });

  it("is told with the name of the gate and its first lines also when the gate printed much", async () => {
    const said: string[] = [];
    const tried = await bench.commitToTrunk("new\n");
    const printed = `The first lines that it printed:\nFAIL a.test.ts\n${"x".repeat(5_000)}`;
    rehearseWithFinding({ ...FAILED, said: printed });

    await lookOnceWith(startBorosTelling(new TroublesSaidOnce((words) => said.push(words))));

    const start =
      `${describeNotUpdated(tried, "was refused by its rehearsal of the gates")} It said: ${FAILED.seen} ` +
      "The first lines that it printed: FAIL a.test.ts ";
    const cut = " [cut]";
    expect(said).toEqual([`${start}${"x".repeat(1_000 - start.length - cut.length)}${cut}`]);
  });
});

describe("a commit refused before its rehearsal", () => {
  it.each<[string, keyof FakePrograms, string]>([
    ["take", "git", "could not be taken into a copy of the code"],
    ["install", "pnpm", "could not be installed"],
    ["doctor", "node", "was refused by its doctor"],
  ])("at %s is told once too", async (_stage, program, refusal) => {
    const tried = await bench.commitToTrunk("new\n");
    bench.writePrograms({ [program]: "echo looking\nprintf '\\033[31mbroken\\033[39m\\n' >&2\nexit 3" });

    await bench.look();
    await bench.look();

    const said = `broken looking ${bench.runtime[program]} ended with 3.`;
    expect(toldOfRefusedCommits()).toEqual([
      `${describeNotUpdated(tried, refusal)} The last it said: ${said}`,
    ]);
  });

  it("since its trunk does not hold the commit that runs is told once too", async () => {
    const tried = await bench.commitToTrunk("new\n");

    await bench.look({ running: UNRELATED });
    await bench.look({ running: UNRELATED });

    const refusal = describeNotUpdated(tried, "could not be taken into a copy of the code", UNRELATED);
    expect(toldOfRefusedCommits()).toEqual([
      `${refusal} The last it said: The trunk main of the project shop does not hold the commit that runs, ${UNRELATED}.`,
    ]);
  });

  it("says the end of a long output of an install, where the cause is", async () => {
    const said: string[] = [];
    const tried = await bench.commitToTrunk("new\n");
    bench.writePrograms({ pnpm: "printf '%05000d\\n' 0\nexit 1" });

    await lookOnceWith(startBorosTelling(new TroublesSaidOnce((words) => said.push(words))));

    const opening = `${describeNotUpdated(tried, "could not be installed")} The last it said: `;
    const ending = ` ${bench.runtime.pnpm} ended with 1.`;
    expect(said).toEqual([`${opening}${"0".repeat(1_000 - opening.length - ending.length)}${ending}`]);
  });
});

describe("the telling of a refused commit", () => {
  it("comes again for a newer commit that is refused", async () => {
    const said: string[] = [];
    const updates = startBorosTelling(new TroublesSaidOnce((words) => said.push(words)));
    bench.writePrograms({ pnpm: "exit 1" });
    const tried = await bench.commitToTrunk("new\n");
    await lookOnceWith(updates);
    const newer = await bench.commitToTrunk("newer\n");
    await lookOnceWith(updates);
    await lookOnceWith(updates);

    const ending = `The last it said: ${bench.runtime.pnpm} ended with 1.`;
    expect(said).toEqual([
      `${describeNotUpdated(tried, "could not be installed")} ${ending}`,
      `${describeNotUpdated(newer, "could not be installed")} ${ending}`,
    ]);
  });

  it("says that a rehearsal that printed nothing said nothing", async () => {
    const tried = await bench.commitToTrunk("new\n");
    bench.writePrograms({ node: scriptOfRehearsal("exit 0") });

    await bench.look();

    const refusal = describeNotUpdated(tried, "was refused by its rehearsal of the gates");
    expect(toldOfRefusedCommits()).toEqual([`${refusal} It said nothing.`]);
  });

  it("waits for its record: a refusal that could not be recorded is told by the look that records it", async () => {
    const { store } = bench;
    await bench.commitToTrunk("new\n");
    bench.writePrograms({ pnpm: "exit 1" });
    const keep = store.transaction.bind(store);
    vi.spyOn(store, "transaction")
      .mockImplementationOnce(keep)
      .mockRejectedValueOnce(new Error("The disk is full."));

    await expect(bench.look()).rejects.toThrow("The disk is full.");
    expect(bench.troubles.told).toEqual([]);

    await bench.look();
    expect(await bench.records()).toHaveLength(1);
    expect(toldOfRefusedCommits()).toHaveLength(1);
  });
});
