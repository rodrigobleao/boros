import { MS_PER_DAY } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { Closing, giveUpLongWaitsOnClosing, WaitGivenUp } from "../../agent/closing.ts";
import { giveUpLongWaitsOnPause, giveUpWhen } from "../../agent/waits-under-pause.ts";
import type { ScheduleAskedAbout } from "../../gates/remote-checks.ts";
import type { RanOnSchedule } from "../../testing/scheduled-checks.ts";
import { streamOfShape, WEEK_SINCE, WEEK_UNTIL, weekToRead } from "../../testing/weekly-readings.ts";
import { takeReadingsDue } from "../readings-due.ts";

const names = ["audit", "whole tests", "sandbox", "nightly", "gone"];
const more = {
  remote: { url: "/data/shop", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop" },
};
const weekThatNamesChecks = (books = [streamOfShape("books")]) =>
  weekToRead(books, undefined, { improve: { weekly: { checks: names } }, more });

const on = (name: string, kind: RanOnSchedule["kind"]) => ({
  name,
  kind,
  startedAt: WEEK_SINCE + MS_PER_DAY,
});
const EVERY_ENDING = [
  on("audit", "ended-well"),
  on("whole tests", "refused"),
  on("sandbox", "without-machine"),
  on("nightly", "cancelled"),
];
const TOLD = {
  kind: "told",
  each: [
    { kind: "passed", name: "audit" },
    { kind: "refused", name: "whole tests" },
    { kind: "did_not_run", name: "sandbox", why: "no_machine" },
    { kind: "did_not_run", name: "nightly", why: "cancelled" },
    { kind: "not_found", name: "gone" },
  ],
};

describe("the checks that a project runs by themselves", () => {
  it.each([
    ["read", [streamOfShape("books")]],
    ["quiet", []],
  ])("are told of a week that is %s, each as it ended in its days", async (kind, histories) => {
    const { app, project, weeks } = await weekThatNamesChecks(histories);
    const asked: ScheduleAskedAbout[] = [];
    const { checks } = app;
    const listScheduledChecks = checks.listScheduledChecks.bind(checks);
    checks.listScheduledChecks = (project, about) => {
      asked.push(about);
      return listScheduledChecks(project, about);
    };
    Object.assign(checks, { scheduled: EVERY_ENDING });
    const closable = giveUpLongWaitsOnClosing(app, new Closing());
    expect(await takeReadingsDue(closable, project)).toEqual({ problems: [] });
    expect(await weeks()).toMatchObject([{ kind, checks: TOLD }]);
    expect(asked).toEqual([{ names, since: WEEK_SINCE, until: WEEK_UNTIL }]);
  });

  it("are told the same through the waits that a pause gives up", async () => {
    const { app, project, weeks } = await weekThatNamesChecks();
    Object.assign(app.checks, { scheduled: EVERY_ENDING });
    const unpaused = giveUpLongWaitsOnPause(
      app,
      giveUpWhen(async () => false),
    );
    expect(await takeReadingsDue(unpaused, project)).toEqual({ problems: [] });
    expect(await weeks()).toMatchObject([{ checks: TOLD }]);
  });

  it("are asked about by no project that names none", async () => {
    const { app, read, weeks } = await weekToRead([streamOfShape("books")]);
    app.checks.listScheduledChecks = async () => {
      throw new Error("Nobody asks.");
    };
    expect(await read()).toEqual({ problems: [] });
    expect((await weeks())[0]).not.toHaveProperty("checks");
  });

  it("stop no reading when the forge does not answer, which is said in it", async () => {
    const { app, read, weeks } = await weekThatNamesChecks();
    app.checks.listScheduledChecks = async () => {
      throw new Error("GitHub gave no answer.");
    };
    expect(await read()).toEqual({ problems: [] });
    expect(await weeks()).toMatchObject([
      { kind: "read", streams: 1, checks: { kind: "not_told", why: "GitHub gave no answer." } },
    ]);
  });

  it("wait with their reading when boros closes while the forge is asked", async () => {
    const { app, project, weeks } = await weekThatNamesChecks();
    const closing = new Closing();
    app.checks.listScheduledChecks = () => {
      closing.beginClosing();
      return new Promise(() => {});
    };
    const closable = giveUpLongWaitsOnClosing(app, closing);
    await expect(takeReadingsDue(closable, project)).rejects.toThrow(WaitGivenUp);
    expect(await weeks()).toEqual([]);
  });
});
