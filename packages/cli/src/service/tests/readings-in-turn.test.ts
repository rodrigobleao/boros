import {
  type Application,
  Closing,
  giveOrderToPause,
  giveUpLongWaitsOnClosing,
  liftOrderToHoldBack,
  type ProjectConfig,
  ProjectConfigSchema,
  type Work,
} from "@boros/application";
import {
  directoryOf,
  issuesUnderReading,
  parkedStream,
  RecordedTroubles,
  waitForEver,
  worthDoing,
} from "@boros/application/testing";
import { EffectIdSchema, ProjectIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { DailyReadings } from "../daily-readings.ts";
import { IssueReadings } from "../issue-readings.ts";
import { ReadingsInTurn } from "../readings-in-turn.ts";

const BEFORE_THE_HOUR_READ = Date.parse("2026-12-28T06:00:00.000Z");
const RUN_OF_ISSUES = /^propose-issues-/;
const RUN_OF_DAYS = /^propose-\d+-1$/;
const OF_DAYS = "the daily reading of the project shop";
const OF_ISSUES = "the reading of the open issues of the project shop";

async function shopWithBothReadingsDue(keys: { improve?: object | undefined } = { improve: {} }) {
  const under = issuesUnderReading({ issues: 1 });
  const project: ProjectConfig = ProjectConfigSchema.parse({ ...under.project, ...keys });
  const troubles = new RecordedTroubles();
  const app = { ...under.app, troubles, projects: directoryOf(project) };
  await app.store.transaction((tx) => tx.append(parkedStream("books", BEFORE_THE_HOUR_READ)));
  const answers = { issues: [{ number: 1, answer: worthDoing() }], findings: [], unexplained: [] };
  app.world.onPropose = () => answers;
  const runs = () => under.asked().map(({ run }) => run.id);
  return { ...under, app, project, troubles, runs, answers };
}

function readingsOf(app: Application) {
  const turns = new ReadingsInTurn(app);
  const daily = new DailyReadings(app, turns);
  const issues = new IssueReadings(app, turns);
  return { daily: () => daily.takeDueReadings(), issues: () => issues.readDueIssues() };
}

const leftByDeadBoros = (id: string): Work => ({
  kind: "run",
  ref: { stream: StreamIdSchema.parse("shop"), id: EffectIdSchema.parse(id) },
});

describe("the daily reading and the reading of the issues of one project", () => {
  it.each([
    ["daily", "issues", RUN_OF_DAYS, RUN_OF_ISSUES, OF_ISSUES],
    ["issues", "daily", RUN_OF_ISSUES, RUN_OF_DAYS, OF_DAYS],
  ] as const)(
    "go one at a time: while the %s one is under way the %s one does not start, tells nothing, and comes at a later look",
    async (first, second, runOfFirst, runOfSecond, subjectOfSecond) => {
      const { app, runs, troubles, answers } = await shopWithBothReadingsDue();
      const readings = readingsOf(app);
      const held = Promise.withResolvers<object>();
      app.world.onPropose = () => held.promise;
      const underWay = readings[first]();
      await readings[second]();
      await expect.poll(runs).toEqual([expect.stringMatching(runOfFirst)]);
      await readings[second]();
      expect(runs()).toHaveLength(1);
      expect(troubles.told).toEqual([]);

      app.world.onPropose = () => answers;
      held.resolve(answers);
      await underWay;
      await readings[second]();
      expect(runs()).toEqual([expect.stringMatching(runOfFirst), expect.stringMatching(runOfSecond)]);
      expect(troubles.told.at(-1)).toEqual({ about: subjectOfSecond, wrong: [] });
    },
  );

  it.each([
    ["daily", "propose-issues-5-1", "propose-5-1"],
    ["issues", "propose-5-1", "propose-issues-5-1"],
  ] as const)(
    "do not start while a run of the other, left by a boros that died, is under way: the %s one",
    async (kind, runOfOther, ownRun) => {
      const { app, runs } = await shopWithBothReadingsDue();
      let left = [leftByDeadBoros(runOfOther)];
      const underWay = { ...app.underWay, list: async () => left };
      const readings = readingsOf({ ...app, underWay });
      await readings[kind]();
      expect(runs()).toEqual([]);
      left = [leftByDeadBoros(ownRun)];
      await readings[kind]();
      expect(runs()).toHaveLength(1);
    },
  );

  it.each([
    ["daily", "In the project shop: The days were not read. No list."],
    ["issues", "In the project shop: The open issues were not read. No list."],
  ] as const)(
    "tell as a trouble that what is under way could not be listed, and are taken once it can: the %s one",
    async (kind, words) => {
      const { app, runs, troubles } = await shopWithBothReadingsDue();
      let fails = true;
      const list = async (): Promise<Work[]> => {
        if (fails) throw new Error("No list.");
        return [];
      };
      const readings = readingsOf({ ...app, underWay: { ...app.underWay, list } });
      await readings[kind]();
      const about = kind === "daily" ? OF_DAYS : OF_ISSUES;
      expect(troubles.told).toEqual([{ about, wrong: [words] }]);
      expect(runs()).toEqual([]);
      fails = false;
      await readings[kind]();
      expect(runs()).toHaveLength(1);
      expect(troubles.told.slice(1)).toEqual([{ about, wrong: [] }]);
      expect(troubles.kindOfEachSubject.get(about)).toBe("lasting");
    },
  );

  it.each([
    ["daily", RUN_OF_DAYS],
    ["issues", RUN_OF_ISSUES],
  ] as const)(
    "end with nothing told, and go to no other project, when boros closes while it waits for the run: the %s one",
    async (kind, run) => {
      const { app: ofShop, project, openIssues, runs, troubles } = await shopWithBothReadingsDue();
      const blog = ProjectConfigSchema.parse({ ...project, id: "blog" });
      openIssues.open(blog);
      const closing = new Closing();
      ofShop.world.onPropose = waitForEver;
      const app = { ...ofShop, projects: directoryOf(project, blog) };
      const reading = readingsOf(giveUpLongWaitsOnClosing(app, closing))[kind]();
      await expect.poll(runs).toEqual([expect.stringMatching(run)]);
      const listed = openIssues.timesListed;
      closing.beginClosing();
      await reading;
      expect(troubles.told).toEqual([]);
      expect(runs()).toHaveLength(1);
      expect(openIssues.timesListed).toBe(listed);
    },
  );

  it("tell what went wrong in a reading that ended as boros closed", async () => {
    const { app: ofShop, openIssues, troubles } = await shopWithBothReadingsDue();
    const closing = new Closing();
    openIssues.listOpenIssues = async () => {
      closing.beginClosing();
      throw new Error("No list.");
    };
    await readingsOf(giveUpLongWaitsOnClosing(ofShop, closing)).issues();
    expect(troubles.told).toEqual([
      { about: OF_ISSUES, wrong: ["In the project shop: The open issues were not read. No list."] },
    ]);
  });

  it.each([
    ["daily", RUN_OF_DAYS],
    ["issues", RUN_OF_ISSUES],
  ] as const)(
    "go on to the other projects in the same turn when a pause of one project ends the run it waits for, tell nothing, and are taken again after it: the %s one",
    async (kind, run) => {
      const { app: ofShop, project, openIssues, runs, troubles, answers } = await shopWithBothReadingsDue();
      const blog = ProjectConfigSchema.parse({ ...project, id: "blog" });
      openIssues.open(blog);
      await ofShop.store.transaction((tx) =>
        tx.append(
          parkedStream("posts", BEFORE_THE_HOUR_READ).map((event) => ({
            ...event,
            meta: { ...event.meta, project: ProjectIdSchema.parse("blog") },
          })),
        ),
      );
      const readOf = () => ofShop.world.requests.map((request) => request.workspace.stream);
      const app = { ...ofShop, projects: directoryOf(project, blog) };
      const readings = readingsOf(app);
      ofShop.world.onPropose = (request) => (request.workspace.stream === "shop" ? waitForEver() : answers);
      const reading = readings[kind]();
      await expect.poll(readOf).toEqual(["shop"]);
      const scope = { kind: "project", origin: { organization: project.organization, project: project.id } };
      expect(await giveOrderToPause(app, { ...scope, kind: "project" })).toMatchObject({ ended: 1 });
      await reading;
      expect(readOf()).toEqual(["shop", "blog"]);
      expect(troubles.told.filter(({ about }) => about.endsWith("shop"))).toEqual([]);
      expect(troubles.told.filter(({ about }) => about.endsWith("blog"))).toHaveLength(1);

      ofShop.world.onPropose = () => answers;
      await liftOrderToHoldBack(app, { ...scope, kind: "project" });
      await readings[kind]();
      expect(readOf().slice(0, 3)).toEqual(["shop", "blog", "shop"]);
      expect(runs()[2]).toBe(runs()[0]);
      expect(runs()[0]).toMatch(run);
    },
  );

  it("ask what is under way for a project that has both alone", async () => {
    const { app, runs } = await shopWithBothReadingsDue({ improve: undefined });
    const list = () => Promise.reject(new Error("No list."));
    await readingsOf({ ...app, underWay: { ...app.underWay, list } }).issues();
    expect(runs()).toHaveLength(1);
  });
});
