import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import {
  directoryOf,
  issuesUnderReading,
  projectWhoseIssuesAreRead,
  RecordedTroubles,
} from "@boros/application/testing";
import { MS_PER_DAY } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ISSUES_LOOK_EVERY_MS, IssueReadings } from "../issue-readings.ts";
import { ReadingsInTurn } from "../readings-in-turn.ts";

const OF_SHOP = "the reading of the open issues of the project shop";
const OF_BLOG = "the reading of the open issues of the project blog";
const TOO_LARGE = {
  kind: "too_large",
  parts: ["Books", "Maps"].map((title) => ({ title, trueWhenDone: `${title} are sold.` })),
};

function shopAndBlogWithIssues(perDay = 40) {
  const under = issuesUnderReading({ issues: 1, read: { perDay } });
  const { project: shop, openIssues } = under;
  const issues = { repository: "acme/blog", label: "boros", authors: ["ana"], read: { perDay } };
  const blog: ProjectConfig = ProjectConfigSchema.parse({ ...shop, id: "blog", issues });
  openIssues.open(blog);
  const troubles = new RecordedTroubles();
  const app = { ...under.app, troubles, projects: directoryOf(shop, blog) };
  under.answerWith({ 1: TOO_LARGE });
  return { ...under, app, troubles, shop, blog, readings: new IssueReadings(app, new ReadingsInTurn(app)) };
}

describe("the readings of the open issues of the projects of one boros", () => {
  it("are taken for each project that asks for it, and open no stream", async () => {
    const { app, asked, troubles, readings } = shopAndBlogWithIssues();
    expect(await readings.readDueIssues()).toBe(0);
    expect(asked().map(({ run }) => run.stream)).toEqual(["shop", "blog"]);
    expect(await app.store.transaction((tx) => tx.streams())).toEqual([]);
    expect(troubles.told).toEqual([
      { about: OF_SHOP, wrong: [] },
      { about: OF_BLOG, wrong: [] },
    ]);
  });

  it("ask neither the forge nor an agent for a project whose file does not ask for it", async () => {
    const { app, asked, openIssues } = issuesUnderReading({ issues: 1 });
    const silent = { ...app, projects: directoryOf(projectWhoseIssuesAreRead(null)) };
    await new IssueReadings(silent, new ReadingsInTurn(silent)).readDueIssues();
    expect(openIssues.timesListed).toBe(0);
    expect(asked()).toEqual([]);
  });

  it("tell what went wrong as a trouble of their own, go on to the next project, and tell when all is well again", async () => {
    const { asked, openIssues, clock, troubles, readings } = shopAndBlogWithIssues();
    openIssues.onList = () => {
      if (openIssues.timesListed === 1) throw new Error("GitHub is away.");
    };
    await readings.readDueIssues();
    expect(asked().map(({ run }) => run.stream)).toEqual(["blog"]);
    clock.advance(1);
    await readings.readDueIssues();
    expect(troubles.told).toEqual([
      { about: OF_SHOP, wrong: ["In the project shop: The open issues were not read. GitHub is away."] },
      { about: OF_BLOG, wrong: [] },
      { about: OF_SHOP, wrong: [] },
      { about: OF_BLOG, wrong: [] },
    ]);
  });
});

describe("a look for open issues to read", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks the forge nothing once the issues of the day are read", async () => {
    const { openIssues, readings, clock } = shopAndBlogWithIssues(1);
    await readings.readDueIssues();
    expect(openIssues.timesListed).toBe(2);
    clock.advance(1);
    await readings.readDueIssues();
    expect(openIssues.timesListed).toBe(2);
  });

  it("comes at once and again each time its pace has passed, until it is stopped", async () => {
    const { asked, openIssues, shop, clock, troubles, readings } = shopAndBlogWithIssues();
    const looks = readings.lookEvery(1_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toHaveLength(2);
    expect(troubles.told.at(-1)).toEqual({ about: "the looks for open issues to read", wrong: [] });

    openIssues.open(shop);
    clock.advance(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(asked()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked()).toHaveLength(3);

    void looks.stop();
    openIssues.open(shop);
    clock.advance(MS_PER_DAY);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked()).toHaveLength(3);
  });

  it("comes every five minutes when boros serves", () => {
    expect(ISSUES_LOOK_EVERY_MS).toBe(300_000);
  });
});
