import { EffectIdSchema, GateNameSchema, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { CheckOnTrunk } from "../../merge/check-on-trunk.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { NO_JOB_WAITS } from "../../testing/checks.ts";
import { handClock } from "../../testing/clocks.ts";
import { ChecksAnsweredByHand, first, second, third, workWithRunsHeld } from "../../testing/entry-line.ts";
import {
  directoryOf,
  TEST_POLICY,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "../../testing/fakes.ts";
import {
  BLOG_WITH_CHECKS,
  cancelThird,
  jobsRun,
  jobsWait,
  type Looking,
  lookWithNoRoundSent,
  lookWithThirdAndFirstSent,
  OF_FIRST,
  OF_THIRD,
  OF_TRUNK,
  startLooking,
} from "../../testing/looks-at-jobs.ts";
import { oneStep, plan } from "../../testing/requests.ts";
import {
  commitSent,
  lastRoundAskedBy,
  recordLastRoundToldStuck,
  recordRoundSent,
} from "../../testing/rounds-asked.ts";
import { ofBlog, planInProject } from "../../testing/stopped-queues.ts";
import { recordChecksSentOnce } from "../record-checks-sent.ts";

const NEWER_OF_THIRD = commitSent("c");
const OF_BLOG = commitSent("e");

const NOTHING_SEEN = { kind: "seen", stuck: [], jobsWaiting: 0, jobsRunning: 0 };
const ONE_WAITS = { ...NOTHING_SEEN, jobsWaiting: 1 };
const UNIT_STUCK = { ...ONE_WAITS, stuck: ["unit"] };

async function expectStuckAtThirdLook({ lookLater }: Pick<Looking, "lookLater">): Promise<void> {
  expect(await lookLater()).toEqual(ONE_WAITS);
  expect(await lookLater()).toEqual(ONE_WAITS);
  expect(await lookLater()).toEqual(UNIT_STUCK);
}

function keepTrunkChecked({ store }: TestApplication, rounds: Pick<CheckOnTrunk, "waiting" | "returned">) {
  const { organization, id: project } = TEST_PROJECT;
  const gate = GateNameSchema.parse("verify");
  const check = { organization, project, trunk: OF_TRUNK, gate, timesAsked: 1, ...rounds };
  return store.transaction((tx) => tx.keepCheckOnTrunk({ kind: "passed", ...check }));
}

async function lookWithRoundOfBlogToo(commitOfBlog = OF_BLOG) {
  const [checks, clock] = [new ChecksAnsweredByHand(), handClock()];
  const policy = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 2 });
  const projects = [PROJECT_CHECKED_ONCE_WHOLE, BLOG_WITH_CHECKS];
  const app = { ...testApplication({ checks, clock, policy }), projects: directoryOf(...projects) };
  await plan(app, first, oneStep);
  await planInProject(app, BLOG_WITH_CHECKS, ofBlog);
  const work = workWithRunsHeld(app);
  await work.endRunOf(first);
  await checks.untilAsked(1);
  await work.endRunOf(ofBlog);
  await checks.untilAsked(2);
  await recordRoundSent(app, first, OF_FIRST);
  const { id: round, ask, purpose } = await lastRoundAskedBy(app, ofBlog);
  const origin = { organization: BLOG_WITH_CHECKS.organization, project: BLOG_WITH_CHECKS.id };
  const sending = { round, ask, purpose, commit: commitOfBlog };
  expect(await recordChecksSentOnce(app, { stream: ofBlog, origin }, sending)).toBe(true);
  return startLooking(app, clock, projects);
}

describe("a job that runs elsewhere, of all that boros asked of the forge", () => {
  it("is found in the awaited round of another project, which has none of its own told stuck then", async () => {
    const looking = await lookWithRoundOfBlogToo();
    const { jobs, lookLater, store, takeAskedForJobs } = looking;
    jobs.set(OF_FIRST, jobsWait("unit")).set(OF_BLOG, jobsRun(1));
    for (let time = 0; time < 4; time++) expect(await lookLater()).toEqual({ ...ONE_WAITS, jobsRunning: 1 });
    takeAskedForJobs();

    jobs.set(OF_BLOG, jobsWait("unit"));
    await expectStuckAtThirdLook(looking);
    expect(takeAskedForJobs()).toEqual([OF_FIRST, OF_BLOG, OF_FIRST, OF_BLOG, OF_FIRST, OF_BLOG]);
    expect(store.logsReadAfter.slice(0, 2)).toMatchObject([
      { project: "shop", after: 0 },
      { project: "blog", after: 0 },
    ]);
  });

  it("is found in the round of a cancelled stream, whose own jobs that wait are counted no more", async () => {
    const looking = await lookWithThirdAndFirstSent();
    const { jobs, lookLater, takeAskedForJobs } = looking;
    await cancelThird(looking);
    jobs.set(OF_FIRST, jobsWait("unit")).set(OF_THIRD, jobsRun(1));
    for (let time = 0; time < 4; time++) expect(await lookLater()).toEqual({ ...ONE_WAITS, jobsRunning: 1 });
    expect(takeAskedForJobs().slice(0, 2)).toEqual([OF_FIRST, OF_THIRD]);

    jobs.set(OF_THIRD, jobsWait("lint"));
    await expectStuckAtThirdLook(looking);
  });

  it("is found in a commit that a newer one of the same round replaced", async () => {
    const looking = await lookWithThirdAndFirstSent();
    const { app, jobs, lookLater, takeAskedForJobs } = looking;
    await recordRoundSent(app, third, NEWER_OF_THIRD);
    jobs.set(NEWER_OF_THIRD, jobsWait("unit")).set(OF_THIRD, jobsRun(1));
    for (let time = 0; time < 4; time++) expect(await lookLater()).toEqual({ ...ONE_WAITS, jobsRunning: 1 });
    expect(takeAskedForJobs().slice(0, 3)).toEqual([NEWER_OF_THIRD, OF_FIRST, OF_THIRD]);

    jobs.set(OF_THIRD, NO_JOB_WAITS);
    await expectStuckAtThirdLook(looking);
  });

  it.each(["judge", "judgeTrunk"] as const)(
    "is found in a commit for as long as this process waits for %s, with an older log that says no round was sent",
    async (question) => {
      const { checks, jobs, looks, lookLater, takeAskedForJobs } = lookWithNoRoundSent();
      const watched = looks.watchCommitsJudged(checks);
      checks.holdNext(2);
      const judgingOne = watched[question](PROJECT_CHECKED_ONCE_WHOLE, OF_TRUNK);
      const judgingSame = watched[question](PROJECT_CHECKED_ONCE_WHOLE, OF_TRUNK);
      jobs.set(OF_TRUNK, jobsRun(1));
      expect(await lookLater()).toEqual({ ...NOTHING_SEEN, jobsRunning: 1 });
      jobs.set(OF_TRUNK, jobsWait("unit"));
      await expectStuckAtThirdLook({ lookLater });
      expect(takeAskedForJobs()).toEqual([OF_TRUNK, OF_TRUNK, OF_TRUNK, OF_TRUNK]);

      checks.letGo();
      expect(await Promise.all([judgingOne, judgingSame])).toEqual([{ kind: "passed" }, { kind: "passed" }]);
      expect(await lookLater()).toEqual(NOTHING_SEEN);
      expect(takeAskedForJobs()).toEqual([]);
    },
  );
});

describe("the commits that a look asks about", () => {
  it("are those of each project, also when two projects sent the same one", async () => {
    const { look, takeAskedForJobs } = await lookWithRoundOfBlogToo(OF_FIRST);
    await look();
    expect(takeAskedForJobs()).toEqual([OF_FIRST, OF_FIRST]);
  });

  it("are once each when the round that the log says was sent is being judged too, and no longer those whose judgement failed", async () => {
    const { checks, looks, look, lookLater, takeAskedForJobs } = await lookWithThirdAndFirstSent();
    checks.holdNext(2);
    checks.onChecks = () => {
      throw new Error("The forge went away.");
    };
    const watched = looks.watchCommitsJudged(checks);
    const judging = [OF_THIRD, OF_TRUNK].map((commit) => watched.judge(PROJECT_CHECKED_ONCE_WHOLE, commit));
    await look();
    expect(takeAskedForJobs().toSorted()).toEqual([OF_THIRD, OF_FIRST, OF_TRUNK]);
    checks.letGo();
    expect((await Promise.allSettled(judging)).map(({ status }) => status)).toEqual(["rejected", "rejected"]);
    await lookLater();
    expect(takeAskedForJobs()).toEqual([OF_THIRD, OF_FIRST]);
  });

  it("are those of a round that is told stuck too", async () => {
    const looking = await lookWithThirdAndFirstSent();
    await recordLastRoundToldStuck(looking.app, third);
    looking.jobs.set(OF_THIRD, jobsWait("unit"));
    await expectStuckAtThirdLook(looking);
  });

  it("are none of a project that names no checks, nor of one that this boros does not have", async () => {
    for (const projects of [[TEST_PROJECT], [BLOG_WITH_CHECKS], []]) {
      const { look, takeAskedForJobs } = await lookWithThirdAndFirstSent(projects);
      expect(await look()).toEqual(NOTHING_SEEN);
      expect(takeAskedForJobs()).toEqual([]);
    }
  });

  it("are found by reading the log of each stream that asked for checks once, and none for a notice that waits", async () => {
    const looking = await lookWithThirdAndFirstSent();
    await cancelThird(looking);
    const pending = await looking.app.store.transaction((tx) => tx.pendingEffects());
    expect(pending.map(({ effect }) => effect.kind)).toContain("Announce");
    await looking.look();
    expect(looking.store.streamsRead.toSorted()).toEqual([first, second, third]);
  });

  it("count as awaited no round whose stream waits for a refused trunk, and its jobs hold a machine still", async () => {
    const { app, jobs, lookLater, look } = await lookWithThirdAndFirstSent();
    const { id } = await lastRoundAskedBy(app, third);
    await keepTrunkChecked(app, { waiting: [EffectIdSchema.parse("of-another"), id], returned: [] });
    jobs.set(OF_THIRD, jobsWait("lint")).set(OF_FIRST, jobsWait("unit"));
    expect(await look()).toEqual(ONE_WAITS);
    jobs.set(OF_THIRD, jobsRun(1));
    expect(await lookLater()).toEqual({ ...ONE_WAITS, jobsRunning: 1 });
  });
});

describe("a round that was sent anew once the trunk passed", () => {
  it("is awaited under its new name, and its jobs are counted", async () => {
    const looking = await lookWithThirdAndFirstSent();
    const { app, jobs } = looking;
    const { id } = await lastRoundAskedBy(app, third);
    await keepTrunkChecked(app, { waiting: [], returned: [id] });
    const renewedAs = EffectIdSchema.parse(app.ids.of(JSON.stringify([id, 1])));
    await recordRoundSent(app, third, NEWER_OF_THIRD, renewedAs);
    jobs.set(NEWER_OF_THIRD, jobsWait("unit")).set(OF_THIRD, jobsWait("lint"));
    await expectStuckAtThirdLook(looking);
  });
});
