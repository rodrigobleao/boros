import { CommitIdSchema, MS_PER_MINUTE, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { listRedTrunksOf } from "../gates/red-trunk.ts";
import { TRUNK_LOOK_INTERVAL_MS } from "../gates/wait-for-trunk.ts";
import { summaryOver } from "../service/front.ts";
import { runUntilIdle } from "../service/run.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { directoryOf, testApplication } from "../testing/fakes.ts";
import { MARK_OF_PRINTED_KEY, PRINTED_KEY } from "../testing/printed-keys.ts";
import {
  askForWork,
  BUILD,
  books,
  breakTrunk,
  maps,
  mending,
  prices,
  refusalBy,
  shopWhoseTrunkBreaks,
  WHAT_VERIFY_PRINTS,
  workAfter,
} from "../testing/red-trunk.ts";
import { statusOf, tell } from "../testing/requests.ts";
import { BLOG } from "../testing/stopped-queues.ts";
import { RecordedTroubles } from "../testing/troubles.ts";

const VERIFY = "the check verify that refuses the trunk of the project shop";
const REPORTED = "The check verify refused the work: build.txt:1 the build does not start";
const ELSEWHERE = CommitIdSchema.parse("e".repeat(40));

const redAt = (trunk: string, waiting: number, reported = REPORTED, gate = "verify") =>
  `The trunk of the project shop is red at ${trunk} for the check ${gate}, which has refused it without the change of any stream since 1970-01-01T00:00:01.000Z. Streams that waited for it when this was first told: ${waiting}, and \`boros status\` says how many wait now. They go on by themselves once it moves or the check passes there, and a request that mends it is judged as usual. By then the check had reported: ${reported}`;
const overAt = (trunk: string, why: string) =>
  `The wait for the trunk of the project shop, red at ${trunk} for the check verify, is over: ${why}.`;
const TRUNK_MOVED = "the trunk moved, and the streams that waited are judged again on top of it";
const CHECK_PASSES = "the check passes there now, and the streams that waited are judged again";
const NOBODY_WAITS = "no stream waits for it any more";

function openShopThatTells(parts = shopWhoseTrunkBreaks()) {
  let started = 0;
  const startBoros = () => {
    const troubles = new RecordedTroubles();
    const app = testApplication({ ...parts, troubles, ids: sequentialIds(`boros-${++started}`) });
    const tellings = (about = VERIFY) =>
      troubles.told.filter((telling) => telling.about === about).map(({ wrong }) => wrong);
    return { app, tellings, troubles };
  };
  return { ...parts, pace: parts.policy.revisit.afterMinutes * MS_PER_MINUTE, startBoros };
}

function withoutRepeats(tellings: readonly (readonly string[])[]): (readonly string[])[] {
  return tellings.filter((wrong, index) => wrong.join() !== tellings[index - 1]?.join());
}

describe("a trunk that a check refuses by itself, among the troubles", () => {
  it("is told once, however many streams come to wait for it and whatever the check prints when it is asked again", async () => {
    const { world, checks, clock, pace, project, startBoros } = openShopThatTells();
    const { app, tellings } = startBoros();
    let times = 0;
    checks.onChecks = () => refusalBy("verify", `It was refused for the time number ${++times}.`);
    await askForWork(app, books, maps, prices);
    const { trunk } = world;
    expect((await listRedTrunksOf(app, project))[0]?.streams).toEqual([maps, books, prices]);
    await workAfter({ app, clock }, pace);

    const told = withoutRepeats(tellings());
    expect(told).toEqual([[redAt(trunk, 1, "It was refused for the time number 3.")]]);
    expect(tellings().length).toBeGreaterThan(3);
    const [red] = await listRedTrunksOf(app, project);
    expect(red?.detail).toMatch(/^It was refused for the time number [4-9]\.$/);
  });

  it.each([
    { how: "the trunk moved", why: TRUNK_MOVED },
    { how: "the check passes on it", why: CHECK_PASSES },
  ])("is told once more when $how, and is told as well from then on", async ({ how, why }) => {
    const { world, checks, clock, pace, startBoros } = openShopThatTells();
    const { app, tellings, troubles } = startBoros();
    const { onChecks } = checks;
    let isGone = false;
    checks.onChecks = (commit) => (isGone ? { kind: "passed" } : onChecks(commit));
    breakTrunk(world);
    await askForWork(app, books, maps, prices);
    const { trunk } = world;

    isGone = true;
    if (how === "the trunk moved") world.memory.repository.land(BUILD, "works again\n");
    await workAfter({ app, clock }, pace);
    expect((await statusOf(app, prices)).status).toBe("merged");
    expect(withoutRepeats(tellings())).toEqual([[redAt(trunk, 1)], [overAt(trunk, why)], []]);
    expect(troubles.kindOfEachSubject.get(VERIFY)).toBe("lasting");
  });

  it("is over when the streams that waited are cancelled, without a word that the trunk is mended", async () => {
    const { world, clock, project, startBoros } = openShopThatTells();
    const { app, tellings } = startBoros();
    breakTrunk(world);
    await askForWork(app, books, maps);
    const { trunk } = world;
    await tell(app, books, { type: "CancelStream" });
    await runUntilIdle(app);
    expect(withoutRepeats(tellings())).toEqual([[redAt(trunk, 1)]]);

    await tell(app, maps, { type: "CancelStream" });
    await workAfter({ app, clock }, 1);
    expect(withoutRepeats(tellings())).toEqual([[redAt(trunk, 1)], [overAt(trunk, NOBODY_WAITS)], []]);
    expect(await listRedTrunksOf(app, project)).toEqual([]);
  });

  it("is told again when the trunk comes back to the commit that it had left", async () => {
    const { world, checks, clock, startBoros } = openShopThatTells();
    const { app, tellings } = startBoros();
    breakTrunk(world);
    await askForWork(app, books, maps);
    const { trunk } = world;
    let isElsewhere = true;
    world.trunkHead = async () => (isElsewhere ? ELSEWHERE : trunk);
    checks.beforeAnswer = () => {
      isElsewhere = false;
    };
    await workAfter({ app, clock }, TRUNK_LOOK_INTERVAL_MS);
    const [first, over, second, ...rest] = withoutRepeats(tellings()).filter((wrong) => wrong.length > 0);
    expect([first, over]).toEqual([[redAt(trunk, 1)], [overAt(trunk, TRUNK_MOVED)]]);
    expect(second?.[0]).toContain(`The trunk of the project shop is red at ${trunk} for the check verify`);
    expect(rest).toEqual([]);
  });

  it("is told of each check by itself, and of no project that has none", async () => {
    const { world, checks, project, startBoros } = openShopThatTells();
    const { app: alone, tellings } = startBoros();
    const app = { ...alone, projects: directoryOf(project, BLOG) };
    const gateOf = (stream: StreamId) => (stream === books || stream === maps ? "verify" : "static");
    checks.onChecks = (commit) => {
      const offered = world.trunkOffers.commits.indexOf(commit);
      if (offered >= 0) return refusalBy(offered === 0 ? "verify" : "static");
      const files = world.memory.repository.filesOf(commit);
      const stream = [books, maps, prices, mending].find((each) => files.has(`src/${each}.ts`)) ?? books;
      return refusalBy(gateOf(stream));
    };
    await askForWork(app, books, maps);
    await askForWork(app, prices, mending);
    const { trunk } = world;
    expect(tellings().at(-1)).toEqual([redAt(trunk, 1, "The check verify refused the work.")]);
    expect(tellings(VERIFY.replace("verify", "static")).at(-1)).toEqual([
      redAt(trunk, 1, "The check static refused the work.", "static"),
    ]);
    expect(tellings(VERIFY.replace("shop", "blog"))).toEqual([]);
    const shown = await listRedTrunksOf(app, project);
    expect(shown.map(({ gate, streams }) => [gate, streams])).toEqual([
      ["verify", [maps, books]],
      ["static", [mending, prices]],
    ]);
  });

  it("is told together with the end of the one before it, when both are new to the owner", async () => {
    const { world, project, startBoros } = openShopThatTells();
    const { app } = startBoros();
    breakTrunk(world);
    await askForWork(app, books, maps);
    await app.store.transaction(async (tx) => {
      const [red] = await tx.checksOnTrunkOf({ organization: project.organization, project: project.id });
      if (red === undefined) throw new Error("The trunk was not found red.");
      await tx.keepCheckOnTrunk({ ...red, trunk: ELSEWHERE, waiting: [], returned: red.waiting });
    });
    const next = startBoros();
    await runUntilIdle(next.app);
    expect(next.tellings()[0]).toEqual([redAt(world.trunk, 1), overAt(ELSEWHERE, TRUNK_MOVED)]);
  });

  it("is told without the key that the check printed and without what commands a terminal", async () => {
    const { world, checks, startBoros } = openShopThatTells();
    const { app, tellings } = startBoros();
    checks.onChecks = () =>
      refusalBy("verify", `\u001b[31mbroken\u001b[0m\u0007\nsigned in with ${PRINTED_KEY}\n\tthe end\u202e`);
    await askForWork(app, books, maps);
    const reported = `broken ${MARK_OF_PRINTED_KEY} the end`;
    expect(tellings().at(-1)).toEqual([redAt(world.trunk, 1, reported)]);
  });
});

describe("a boros that starts again while the trunk is red", () => {
  it("tells the same and shows the same before it asked anything, and tells the end once", async () => {
    const { world, checks, clock, project, startBoros } = openShopThatTells();
    const before = startBoros();
    breakTrunk(world);
    await askForWork(before.app, books, maps, prices);
    const { trunk } = world;
    const red = {
      project: "shop",
      commit: trunk,
      gate: "verify",
      since: clock.now(),
      streams: [maps, books, prices],
      detail: WHAT_VERIFY_PRINTS,
    };
    const judged = checks.judged.length;

    const after = startBoros();
    expect((await summaryOver(after.app, project, 1)).checksThatRefuseTheTrunk).toEqual([red]);
    await runUntilIdle(after.app);
    expect(checks.judged).toHaveLength(judged);
    expect(withoutRepeats(after.tellings())).toEqual(withoutRepeats(before.tellings()));
    expect(withoutRepeats(after.tellings())).toEqual([[redAt(trunk, 1)]]);

    world.memory.repository.land(BUILD, "works again\n");
    const last = startBoros();
    await workAfter({ app: last.app, clock }, TRUNK_LOOK_INTERVAL_MS);
    expect(withoutRepeats(last.tellings())).toEqual([[redAt(trunk, 1)], [overAt(trunk, TRUNK_MOVED)], []]);
    expect((await summaryOver(last.app, project, 1)).checksThatRefuseTheTrunk).toEqual([]);

    const later = startBoros();
    await runUntilIdle(later.app);
    expect(withoutRepeats(later.tellings())).toEqual([[]]);
  });

  it("tells the end that the one before it saw and died before it could say", async () => {
    const { world, clock, startBoros } = openShopThatTells();
    const { app } = startBoros();
    breakTrunk(world);
    await askForWork(app, books, maps);
    const { trunk } = world;
    world.memory.repository.land(BUILD, "works again\n");
    clock.advance(TRUNK_LOOK_INTERVAL_MS);
    const troubles = new RecordedTroubles();
    const telling = troubles.tell.bind(troubles);
    troubles.tell = (about, wrong) => {
      if (wrong.some((words) => words.startsWith("The wait for the trunk"))) throw new Error("It died.");
      telling(about, wrong);
    };
    await expect(runUntilIdle({ ...app, troubles })).rejects.toThrow("It died.");

    const next = startBoros();
    await runUntilIdle(next.app);
    expect(withoutRepeats(next.tellings())).toEqual([[overAt(trunk, TRUNK_MOVED)], []]);
  });
});
