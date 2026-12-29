import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import {
  directoryOf,
  issuesUnderReading,
  listTroubles,
  parkedStream,
  RecordedTroubles,
  worthDoing,
} from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RequestSchema, submit, work } from "../../commands/commands.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { afterAPaceOf } from "../../testing/witness.ts";
import { type Serving, serve } from "../serve.ts";

const POLL_MS = 10;
const BEFORE_THE_HOUR_READ = Date.parse("2026-12-28T06:00:00.000Z");
const NO_TOKENS = { tokens: [] };
const ANY_PORT = "127.0.0.1:0";

let dataDir: string;
let serving: Serving | undefined;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-issue-readings-"));
});
afterEach(async () => {
  await serving?.close();
  serving = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

function shopWithIssueToRead() {
  const under = issuesUnderReading({ issues: 1 });
  under.answerWith({ 1: worthDoing() });
  const troubles = new RecordedTroubles();
  const app = { ...under.app, troubles, projects: directoryOf(under.project) };
  const countLooks = () =>
    troubles.told.filter(({ about }) => about === "the reading of the open issues of the project shop")
      .length;
  return { ...under, app, countLooks };
}

const serveLookingForIssues = (app: ReturnType<typeof shopWithIssueToRead>["app"]) =>
  serve(app, dataDir, NO_TOKENS, ANY_PORT, undefined, undefined, undefined, undefined, undefined, POLL_MS);

const steps = [{ title: "Draw the maps", instructions: "Draw them." }];
const request = RequestSchema.parse({ intent: "Sell maps.", stream: "maps", steps });

describe("a boros that serves a project whose issues are read", () => {
  it("reads the ones that are due as it starts, opens nothing from them, and looks for none once it is closed", async () => {
    const { app, asked, answerOf, countLooks } = shopWithIssueToRead();
    const open = await serveLookingForIssues(app);
    serving = open;
    await waitOnTheClockUntil(() => countLooks() > 2);
    expect(asked()).toHaveLength(1);
    expect((await answerOf(1))?.answer.kind).toBe("worth_doing");
    expect(await app.store.transaction((tx) => tx.streams())).toEqual([]);

    await open.close();
    serving = undefined;
    const looked = countLooks();
    await afterAPaceOf(POLL_MS, waitOnTheClockUntil);
    expect(countLooks()).toBe(looked);
  });

  it("does not wait as it closes for the reader at work, tells nothing, and the next boros finds what it answered and asks nobody", async () => {
    const { app, asked, looks, answerOf, countLooks } = shopWithIssueToRead();
    const reader = Promise.withResolvers<object>();
    app.world.onPropose = () => reader.promise;
    const first = await serveLookingForIssues(app);
    await waitOnTheClockUntil(() => asked().length === 1);
    await first.close();
    expect((await looks()).map(({ issues }) => issues?.kind)).toEqual(["asked"]);
    expect(listTroubles(app.troubles)).toEqual([]);

    reader.resolve({ issues: [{ number: 1, answer: worthDoing() }] });
    await waitOnTheClockUntil(async () => (await app.world.list()).length === 0);
    const looked = countLooks();
    serving = await serveLookingForIssues(app);
    await waitOnTheClockUntil(() => countLooks() > looked);
    expect((await answerOf(1))?.answer.kind).toBe("worth_doing");
    expect(asked()).toHaveLength(1);
  });

  it("starts one of its two readings alone when both are due as it starts", async () => {
    const { app: ofIssues, project, asked } = shopWithIssueToRead();
    const app = {
      ...ofIssues,
      projects: directoryOf(ProjectConfigSchema.parse({ ...project, improve: {} })),
    };
    await app.store.transaction((tx) => tx.append(parkedStream("books", BEFORE_THE_HOUR_READ)));
    const reader = Promise.withResolvers<object>();
    app.world.onPropose = () => reader.promise;
    serving = await serveLookingForIssues(app);
    const readers = () => asked().filter(({ purpose }) => purpose === "propose");
    await waitOnTheClockUntil(() => readers().length > 0);
    await afterAPaceOf(POLL_MS, waitOnTheClockUntil);
    const started = readers().map(({ run }) => run.id);
    reader.resolve({ findings: [], unexplained: [], issues: [] });
    expect(started).toEqual([expect.stringMatching(/^propose-\d+-1$/)]);
  });

  it("looks once as it starts, and not again before its pace has passed", async () => {
    const { app, countLooks } = shopWithIssueToRead();
    serving = await serve(app, dataDir, NO_TOKENS, ANY_PORT);
    await waitOnTheClockUntil(() => countLooks() > 0);
    await afterAPaceOf(POLL_MS, waitOnTheClockUntil);
    expect(countLooks()).toBe(1);
  });

  it("carries a stream into the trunk while a reader is still at work", async () => {
    const { app, project, asked } = shopWithIssueToRead();
    const reader = Promise.withResolvers<object>();
    app.world.onPropose = () => reader.promise;
    await submit(app, project, request);
    serving = await serveLookingForIssues(app);
    await waitOnTheClockUntil(() => app.world.log.includes("merge maps"));
    const readers = () => asked().filter(({ purpose }) => purpose === "propose");
    await waitOnTheClockUntil(() => readers().length === 1);
    expect(app.world.log.filter((line) => line.startsWith("propose "))).toEqual([]);
    reader.resolve({ issues: [] });
  });
});

describe("boros run", () => {
  it("reads no issue", async () => {
    const { app, project, openIssues, asked } = shopWithIssueToRead();
    await submit(app, project, request);
    await work(app, dataDir);
    expect(app.world.log).toContain("merge maps");
    expect(openIssues.timesListed).toBe(0);
    expect(asked().filter(({ purpose }) => purpose === "propose")).toEqual([]);
  });
});
