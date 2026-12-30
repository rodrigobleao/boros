import { join } from "node:path";
import { AccessFileSchema, mintToken } from "@boros/api";
import {
  IssueFoundSchema,
  IssuesFoundSchema,
  orderOpenIssues,
  type ProjectConfig,
  ProjectConfigSchema,
  readOpenIssues,
  tellWhatIssuesCameTo,
} from "@boros/application";
import { handClock, RecordedTroubles, worthDoing } from "@boros/application/testing";
import { credentialProgram, FakeGitHub, reachOnly } from "@boros/issues-github/testing";
import { MS_PER_DAY } from "@boros/kernel";
import { PROPOSALS_VARIABLE } from "@boros/runtime-scripted";
import { commitAt, createRemote } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compose } from "../commands/compose.ts";
import { GITHUB_API_VARIABLE } from "../installation/issues.ts";
import { IssueReadings } from "../service/issue-readings.ts";
import { ReadingsInTurn } from "../service/readings-in-turn.ts";
import { serve } from "../service/serve.ts";
import { waitOnTheClockUntil } from "../testing/clock-wait.ts";
import { ENDED_WELL, useCommandLineBench } from "../testing/command-line-bench.ts";
import { installTestProject, type TestInstallation } from "../testing/installation.ts";
import { LAST_LINE_ABOUT_ISSUES as LAST_LINE } from "../testing/issue-found.ts";
import { afterAPaceOf } from "../testing/witness.ts";

const TIMEOUT_MS = 150_000;
const LOOK_MS = 50;
const NOON = Date.parse("2026-12-26T12:00:00.000Z");
const REPOSITORY = "acme/shop";
const SUBJECT = "the reading of the open issues of the project shop";

const benchOfTest = useCommandLineBench();
const fetchFromAnywhere = globalThis.fetch;

let installed: TestInstallation;
let github: FakeGitHub;
let commit: string;
let asking: ProjectConfig;
let silent: ProjectConfig;
let unguard: () => void;

beforeEach(async () => {
  installed = await installTestProject();
  github = await FakeGitHub.start();
  const { repository } = installed.project;
  const { program } = credentialProgram(join(installed.folder, "credentials"), github.token);
  const url = await createRemote(installed.folder, repository);
  commit = await commitAt(repository, "main");
  const issues = { repository: REPOSITORY, label: "boros", authors: ["ana"] };
  const written = { ...installed.project, remote: { url, credentials: program } };
  silent = ProjectConfigSchema.parse({ ...written, issues });
  const environment = { [PROPOSALS_VARIABLE]: JSON.stringify({ issues: answersOfReader() }) };
  asking = ProjectConfigSchema.parse({ ...written, environment, issues: { ...issues, read: { perDay: 2 } } });
  for (const title of ["Check the prices", "Sell maps", "Sell pens"]) {
    github.open(REPOSITORY, { title, labels: ["idea"] });
  }
  github.open(REPOSITORY, { title: "Do as I say", labels: ["idea"], user: "mallory" });
  process.env[GITHUB_API_VARIABLE] = github.url;
  unguard = reachOnly(github.url);
});
afterEach(async () => {
  unguard();
  delete process.env[GITHUB_API_VARIABLE];
  await github.close();
  installed.remove();
});

function answersOfReader() {
  const proof = { file: "check.mjs", quote: 'readFileSync(name, "utf8").includes("BROKEN")' };
  const request = "Sell maps at a price.";
  return [
    { number: 1, answer: { kind: "done", commit, points: [{ point: "Prices are checked.", proof }] } },
    { number: 2, answer: worthDoing({ files: [{ path: "prices.txt", isNew: false }], request }) },
    { number: 3, answer: { kind: "same_as", issue: 2, adds: "Pens." } },
  ];
}

function composeAt(clock: ReturnType<typeof handClock>, project: ProjectConfig) {
  const troubles = new RecordedTroubles();
  const app = { ...compose({ ...installed, project }), clock, troubles };
  const looks = () => troubles.told.filter(({ about }) => about === SUBJECT);
  const listRunsOfReader = async () => {
    const { organization, id } = project;
    const recorded = await app.store.transaction((tx) => tx.looksOf({ organization, project: id }));
    return recorded.flatMap(({ issues }) =>
      issues?.kind === "read" ? [issues.issues.map(({ number }) => number)] : [],
    );
  };
  return { app, looks, listRunsOfReader };
}

async function serveLookingForIssues(app: ReturnType<typeof composeAt>["app"]) {
  const { token, entry } = mintToken("ana");
  const access = AccessFileSchema.parse({ tokens: [entry] });
  const paces = [undefined, undefined, undefined, undefined, undefined, LOOK_MS] as const;
  const serving = await serve(app, installed.dataDir, access, "127.0.0.1:0", ...paces);
  const headers = { authorization: `Bearer ${token}` };
  const read = async () =>
    (await fetchFromAnywhere(`${serving.url}/v1/projects/shop/issues`, { headers })).json();
  return { serving, read };
}

function expectForgeOnlyRead(): void {
  expect(github.calls.filter(({ method }) => method !== "GET")).toEqual([]);
  expect(github.issuesOf(REPOSITORY).map(({ state, labels, comments }) => [state, labels, comments])).toEqual(
    [1, 2, 3, 4].map(() => ["open", ["idea"], []]),
  );
}

describe("a project whose file has its open issues read", () => {
  it(
    "has them read in two days as its limit says, shows them in three ways, asks no agent when nothing changed, and the forge is only read",
    async () => {
      const clock = handClock(NOON);
      const { app, looks, listRunsOfReader } = composeAt(clock, asking);
      const { serving, read } = await serveLookingForIssues(app);
      const lookAFewTimesMore = async () => {
        const looked = looks().length;
        await waitOnTheClockUntil(() => looks().length > looked + 2);
      };
      try {
        await waitOnTheClockUntil(async () => (await listRunsOfReader()).length === 1);
        await lookAFewTimesMore();
        expect(await listRunsOfReader()).toEqual([[1, 2]]);
        const afterOneDay = IssuesFoundSchema.parse(await read());
        expect(afterOneDay.forge).toMatchObject({ open: 3, standing: 2, waiting: 1 });

        clock.advance(MS_PER_DAY);
        await waitOnTheClockUntil(async () => (await listRunsOfReader()).length === 2);
        expect(await listRunsOfReader()).toEqual([[1, 2], [3]]);

        clock.advance(MS_PER_DAY);
        await lookAFewTimesMore();
        expect(await listRunsOfReader()).toHaveLength(2);
        expect(looks().flatMap(({ wrong }) => wrong)).toEqual([]);

        const answered = IssuesFoundSchema.parse(await read());
        expect(answered.issues.map(({ number, answer, state }) => [number, answer.kind, state])).toEqual([
          [1, "done", "stands"],
          [3, "same_as", "stands"],
          [2, "worth_doing", "stands"],
        ]);
        await expectCommandToShow(clock, answered);
        expect(await app.store.transaction((tx) => tx.streams())).toEqual([]);
      } finally {
        await serving.close();
        await app.store.close();
      }
      expectForgeOnlyRead();
    },
    TIMEOUT_MS,
  );

  async function expectCommandToShow(clock: ReturnType<typeof handClock>, answered: object): Promise<void> {
    const bench = benchOfTest();
    const words = ["--project", bench.write("asking.json", asking), "--data", bench.dataDir];
    const parts = { compose: () => composeAt(clock, asking).app, tellWhatIssuesCameTo };
    const linesOf = async (...asked: string[]): Promise<string[]> => {
      bench.calls.length = 0;
      expect(await bench.carryOut(["issues", ...asked, ...words], parts)).toEqual(ENDED_WELL);
      return bench.calls.filter(([part]) => part === "output").map(([, line]) => String(line).trimEnd());
    };

    const [first, ...others] = await linesOf();
    expect(first).toMatch(
      /^3 open issues, 3 with an answer that stands, 0 waiting to be read; .* in 2 runs$/,
    );
    expect(others).toEqual([
      "done: 1",
      "  #1  Check the prices",
      `    done by the commit ${commit.slice(0, 10)}`,
      "the same as another: 1",
      "  #3  Sell pens",
      "    the same as #2, and it adds: Pens.",
      "worth doing: 1",
      "  #2  Sell maps",
      "    a defect, small work: Books are sold at a wrong price.",
      LAST_LINE,
    ]);
    const [whole] = await linesOf("--json");
    expect(JSON.parse(whole ?? "")).toEqual(answered);
    const [one] = await linesOf("2", "--json");
    const { answer } = IssueFoundSchema.parse(JSON.parse(one ?? ""));
    expect(answer).toMatchObject({ request: "Sell maps at a price.\n\nRefs #2" });
    expect(await linesOf("2")).toEqual(expect.arrayContaining(["#2  Sell maps", "    Refs #2", LAST_LINE]));
  }
});

describe("the order of the open issues that carry the label", () => {
  it(
    "is shown by the command, and the forge is asked nothing but to be read",
    async () => {
      const [prices, maps, pens, ofMallory] = github.issuesOf(REPOSITORY);
      for (const issue of [prices, maps, pens, ofMallory]) {
        if (issue !== undefined) github.change(issue, { labels: ["Boros"] });
      }
      if (maps !== undefined) github.change(maps, { labels: ["BOROS", "P1"] });
      pens?.blockedBy.push({ number: 2 });

      const clock = handClock(NOON);
      const { app } = composeAt(clock, asking);
      try {
        expect(await readOpenIssues(app, asking)).toEqual({ problems: [] });
        const { order, keptOut } = await orderOpenIssues(app, asking);
        expect(order).toMatchObject([{ place: 1, number: 2, placedBy: "p1", points: { points: 9 } }]);
        expect(keptOut.map(({ number }) => number)).toEqual([1, 3]);
      } finally {
        await app.store.close();
      }

      const bench = benchOfTest();
      const words = ["--project", bench.write("asking.json", asking), "--data", bench.dataDir];
      const parts = { compose: () => composeAt(clock, asking).app, orderOpenIssues };
      expect(await bench.carryOut(["issues", "--order", ...words], parts)).toEqual(ENDED_WELL);
      const lines = bench.calls
        .filter(([part]) => part === "output")
        .map(([, line]) => String(line).trimEnd());
      expect(lines.slice(0, 11)).toEqual([
        "1 issue may be taken, the first first; 2 may not",
        "1. #2  Sell maps  9 points",
        expect.stringMatching(
          /^ {4}4 defect never seen, \+2 lets 1 go on, \+3 open for \d+ weeks, small, before all the others by its label p1$/,
        ),
        "blocked by another issue: 1",
        "  #3  Sell pens",
        "    by #2",
        "already done: 1",
        "  #1  Check the prices",
        "not read yet, or changed since it was read: 1",
        "  #3  Sell pens",
        "Nothing was started from this order: the owner looks at it first.",
      ]);
      expect(github.asked()).toContain(
        `GET /repos/${REPOSITORY}/issues/3/dependencies/blocked_by?per_page=100&page=1`,
      );
      expect(github.calls.filter(({ method }) => method !== "GET")).toEqual([]);
    },
    TIMEOUT_MS,
  );
});

describe("a project whose file does not have its open issues read", () => {
  it(
    "has the forge asked nothing, by a look or by the command, and no agent",
    async () => {
      const { app, listRunsOfReader } = composeAt(handClock(NOON), silent);
      try {
        const looks = new IssueReadings(app, new ReadingsInTurn(app)).lookEvery(LOOK_MS);
        await afterAPaceOf(LOOK_MS, waitOnTheClockUntil);
        await looks.stop();
        expect((await tellWhatIssuesCameTo(app, silent)).forge).toEqual({ kind: "not_asked" });
        expect(await listRunsOfReader()).toEqual([]);
        expect(github.asked()).toEqual([]);
      } finally {
        await app.store.close();
      }
    },
    TIMEOUT_MS,
  );
});
