import { type Application, keepOpenTroubles, listTroublesToShow } from "@boros/application";
import {
  handClock,
  holdsPartOfPrintedKey,
  MARK_OF_PRINTED_KEY,
  PRINTED_KEY,
  RecordedTroubles,
} from "@boros/application/testing";
import { type CommitId, CommitIdSchema, InstantSchema } from "@boros/kernel";
import { gitOutput } from "@boros/workspace-git";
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

async function lookOnceAndListOpenTroubles(): Promise<readonly string[]> {
  const troubles = new RecordedTroubles();
  const app = { store: bench.store, clock: handClock(), troubles };
  const keeping = await keepOpenTroubles(app, () => {});
  await lookOnceWith(startBorosTelling(troubles));
  await keeping.endAfterLastWrite();
  return (await listTroublesToShow(app)).map(({ about }) => about);
}

function toldOfRefusedCommits(): readonly string[] {
  expect(bench.troubles.told.every(({ about }) => about === REFUSED)).toBe(true);
  return bench.troubles.told.flatMap(({ wrong }) => wrong);
}

function describeNotUpdated(tried: CommitId, refusal: string, running: CommitId = bench.running): string {
  return `This boros was not updated: commit ${tried.slice(0, 10)} ${refusal}, and ${running.slice(0, 10)} went on running.`;
}

describe("a commit whose rehearsal fails", () => {
  it("leaves the runtime where it was, and is told in the same words by each look of this boros and of the next", async () => {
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
    const toldByOneLook = [
      { about: REFUSED, wrong: [trouble] },
      { about: LOOKS, wrong: [] },
    ];
    expect(troubles.told.slice(0, 6)).toEqual([...toldByOneLook, ...toldByOneLook, ...toldByOneLook]);
    expect(toldByNextBoros.told.slice(0, 4)).toEqual([...toldByOneLook, ...toldByOneLook]);
    expect(await bench.records()).toHaveLength(1);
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

  it("is told by the boros that refused it with the end of what was printed when no finding says why", async () => {
    const said: string[] = [];
    const tried = await bench.commitToTrunk("new\n");
    bench.writePrograms({ node: scriptOfRehearsal("printf '%0999d\\n' 0 0 0\nexit 1") });

    const updates = startBorosTelling(new TroublesSaidOnce((words) => said.push(words)));
    await lookOnceWith(updates);
    await lookOnceWith(updates);

    const refusal = describeNotUpdated(tried, "was refused by its rehearsal of the gates");
    const opening = `${refusal} The last it said: `;
    const ending = ` ${bench.runtime.node} ended with 1.`;
    expect(said).toEqual([`${opening}${"0".repeat(1_000 - opening.length - ending.length)}${ending}`]);
  });
});

describe("a commit refused before its rehearsal", () => {
  it.each<[string, keyof FakePrograms, string]>([
    ["take", "git", "could not be taken into a copy of the code"],
    ["install", "pnpm", "could not be installed"],
    ["doctor", "node", "was refused by its doctor"],
  ])("at %s is told by each look in the same words too", async (_stage, program, refusal) => {
    const tried = await bench.commitToTrunk("new\n");
    bench.writePrograms({ [program]: "echo looking\nprintf '\\033[31mbroken\\033[39m\\n' >&2\nexit 3" });

    await bench.look();
    await bench.look();

    const said = `broken looking ${bench.runtime[program]} ended with 3.`;
    const trouble = `${describeNotUpdated(tried, refusal)} The last it said: ${said}`;
    expect(toldOfRefusedCommits()).toEqual([trouble, trouble]);
  });

  it("since its trunk does not hold the commit that runs is told by each look in the same words too", async () => {
    const tried = await bench.commitToTrunk("new\n");

    await bench.look({ running: UNRELATED });
    await bench.look({ running: UNRELATED });

    const refusal = describeNotUpdated(tried, "could not be taken into a copy of the code", UNRELATED);
    const trouble = `${refusal} The last it said: The trunk main of the project shop does not hold the commit that runs, ${UNRELATED}.`;
    expect(toldOfRefusedCommits()).toEqual([trouble, trouble]);
  });

  it("says the end of a long output of an install, where the cause is", async () => {
    const said: string[] = [];
    const tried = await bench.commitToTrunk("new\n");
    bench.writePrograms({ pnpm: "printf '%0999d\\n' 0 0 0\nexit 1" });

    await lookOnceWith(startBorosTelling(new TroublesSaidOnce((words) => said.push(words))));

    const opening = `${describeNotUpdated(tried, "could not be installed")} The last it said: `;
    const ending = ` ${bench.runtime.pnpm} ended with 1.`;
    expect(said).toEqual([`${opening}${"0".repeat(1_000 - opening.length - ending.length)}${ending}`]);
  });
});

describe("the telling of a refused commit", () => {
  it("keeps it among the open troubles of each boros that starts while the trunk is at it, and no longer", async () => {
    await bench.commitToTrunk("new\n");
    bench.writePrograms({ pnpm: "exit 1" });

    expect(await lookOnceAndListOpenTroubles()).toEqual([REFUSED]);
    expect(await lookOnceAndListOpenTroubles()).toEqual([REFUSED]);

    await gitOutput(bench.repository, ["update-ref", "refs/heads/main", bench.running]);
    expect(await lookOnceAndListOpenTroubles()).toEqual([]);
  });

  it("is made from its record by a boros that did not refuse it, and names the commit that runs now", async () => {
    const tried = await bench.commitToTrunk("new\n");
    const refused = { running: UNRELATED, tried, stage: "install", said: "no such package" } as const;
    await bench.store.transaction((tx) =>
      tx.recordInstallation({ kind: "updateRefused", ...refused, at: InstantSchema.parse(1) }),
    );

    await bench.look();

    expect(toldOfRefusedCommits()).toEqual([
      `${describeNotUpdated(tried, "could not be installed")} The last it said: no such package`,
    ]);
    expect(bench.callsOfPrograms()).toEqual([]);
  });

  it("holds a mark in place of a line that holds a key, as its record does", async () => {
    const tried = await bench.commitToTrunk("new\n");
    bench.writePrograms({ pnpm: `echo 'signed in with ${PRINTED_KEY}'\nexit 1` });

    await bench.look();
    await bench.look();

    const said = `${MARK_OF_PRINTED_KEY} ${bench.runtime.pnpm} ended with 1.`;
    const trouble = `${describeNotUpdated(tried, "could not be installed")} The last it said: ${said}`;
    expect(toldOfRefusedCommits()).toEqual([trouble, trouble]);
    expect(holdsPartOfPrintedKey(JSON.stringify(bench.troubles.told))).toBe(false);
  });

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

  it("is over once a newer commit is ready to run, and once the trunk is back at the commit that runs", async () => {
    const { troubles, repository, running } = bench;
    const over = { about: REFUSED, wrong: [] };
    const updates = startBorosTelling(troubles);
    const refuseCommit = async (text: string) => {
      bench.writePrograms({ pnpm: "exit 1" });
      await bench.commitToTrunk(text);
      await lookOnceWith(updates);
      expect(troubles.told.at(-1)?.wrong).toHaveLength(1);
    };

    await refuseCommit("new\n");
    bench.writePrograms({ node: scriptOfRehearsal(scriptThatAnswersFindings(PASSED)) });
    await bench.commitToTrunk("newer\n");
    await lookOnceWith(updates);
    expect(troubles.told.slice(1)).toEqual([over]);
    await lookOnceWith(updates);
    expect(troubles.told.slice(1)).toEqual([over, over]);

    await refuseCommit("newest\n");
    await gitOutput(repository, ["update-ref", "refs/heads/main", running]);
    await lookOnceWith(updates);
    expect(troubles.told.slice(4)).toEqual([over]);
    expect(troubles.kindOfEachSubject.get(REFUSED)).toBe("lasting");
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
