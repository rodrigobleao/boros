import { InstantSchema, NO_USAGE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TEST_POLICY } from "../../testing/fakes.ts";
import {
  type IssuesUnderReading,
  issuesUnderReading,
  START_OF_READINGS,
  worthDoing,
} from "../../testing/readings-of-issues.ts";
import { historyToldBy } from "../../testing/signals.ts";
import { opened, parked } from "../../testing/stored.ts";
import { orderOpenIssues } from "../issues-order.ts";

const books = StreamIdSchema.parse("books");
const NOTHING_KEPT_OUT: unknown[] = [];

const stepIn = (paths?: string[]) => ({ title: "Sell", instructions: "Write it.", paths });
const planned = (...paths: (string[] | undefined)[]) => ({
  type: "StreamPlanned",
  intent: "Sell books",
  plan: paths.map(stepIn),
});
const started = {
  type: "RunStarted",
  step: 0,
  attempt: 1,
  route: { runtime: "fake" },
};
const succeeded = { type: "RunSucceeded", step: 0, attempt: 1, usage: NO_USAGE, summary: "Done." };
const passed = { type: "GatesPassed", purpose: "step" };

async function issueThatTouches(...files: string[]): Promise<IssuesUnderReading> {
  const under = issuesUnderReading();
  under.openIssues.open(under.project, {
    labels: ["boros"],
    openedAt: InstantSchema.parse(START_OF_READINGS),
  });
  under.answerWith({ 1: worthDoing({ files: files.map((path) => ({ path, isNew: true })) }) });
  expect(await under.read()).toEqual({ problems: [] });
  return under;
}

const tellBooks = ({ app }: IssuesUnderReading, ...bodies: unknown[]) =>
  app.store.transaction((tx) =>
    tx.append(
      historyToldBy(
        "books",
        bodies.map((body) => [START_OF_READINGS, body] as const),
      ),
    ),
  );

async function sealFile({ app, project }: IssuesUnderReading, path: string) {
  const workspace = await app.workspaces.prepare(project, books);
  app.world.memory.write(workspace.path, path, "export const maps = 1;\n");
  return app.workspaces.seal(project, books, { ask: 1, step: 0, attempt: 1, title: "Sell" });
}

async function whyKeptOut({ app, project }: IssuesUnderReading) {
  const { state, keptOut } = await orderOpenIssues(app, project);
  expect(state).toEqual({ kind: "made" });
  return keptOut.flatMap(({ why }) => why);
}

const sharedWithBooks = (...files: string[]) => [{ kind: "files_in_common", stream: "books", files }];

describe("an issue that touches a file of a stream at work", () => {
  it("is kept out by what the stream sealed, with the stream and the file", async () => {
    const under = await issueThatTouches("src/maps.ts", "src/pens.ts");
    const commit = await sealFile(under, "src/maps.ts");
    const sealed = { type: "StepSealed", step: 0, commit };
    await tellBooks(under, planned(undefined, undefined), started, succeeded, passed, sealed);
    expect(await whyKeptOut(under)).toEqual(sharedWithBooks("src/maps.ts"));
  });

  it("is kept out by what the stream holds once it was put on top of the trunk", async () => {
    const under = await issueThatTouches("src/maps.ts");
    const head = await sealFile(under, "src/maps.ts");
    const before = under.app.world.trunk;
    const sealed = { type: "StepSealed", step: 0, commit: before };
    const assessed = {
      type: "ChangeAssessed",
      head: before,
      tier: "T1",
      because: "So.",
      files: 1,
      lines: 1,
    };
    const rebased = { type: "StreamRebased", head };
    await tellBooks(under, planned(undefined), started, succeeded, passed, sealed, assessed, rebased);
    expect(await whyKeptOut(under)).toEqual(sharedWithBooks("src/maps.ts"));
  });

  it("is kept out by the paths of the plan of the stream", async () => {
    const under = await issueThatTouches("src/maps.ts", "tests/maps.ts");
    await tellBooks(under, planned(undefined, ["src/**"], ["tests/pens.ts"]), started);
    expect(await whyKeptOut(under)).toEqual(sharedWithBooks("src/maps.ts"));
  });

  it("is kept out by the paths of the newest plan alone", async () => {
    const under = await issueThatTouches("src/maps.ts", "src/pens.ts");
    const { route } = started;
    const asked = { type: "ReplanningStarted", step: 0, feedback: { kind: "run_failed", why: "So." }, route };
    const steps = [stepIn(["src/pens.ts"]), stepIn()];
    const replanned = { type: "StreamReplanned", step: 0, steps, assumptions: [], usage: NO_USAGE };
    await tellBooks(under, planned(["src/maps.ts"]), started, asked, replanned);
    expect(await whyKeptOut(under)).toEqual(sharedWithBooks("src/pens.ts"));
  });

  it("is not kept out by a stream of an issue whose answer leaves nothing to do", async () => {
    const under = await issueThatTouches("src/maps.ts");
    under.openIssues.open(under.project);
    under.answerWith({ 2: { kind: "same_as", issue: 1 } });
    under.clock.advance(1);
    expect(await under.read()).toEqual({ problems: [] });
    await tellBooks(under, { ...opened, intent: "Sell books.\n\nRefs #2" });
    expect(await whyKeptOut(under)).toEqual(NOTHING_KEPT_OUT);
  });

  it.each([
    ["names it by its reference", { ...opened, intent: "Sell books.\n\nRefs #1" }],
    [
      "was asked in it",
      { ...opened, askedIn: { address: "https://github.com/acme/shop/issues/1", number: 1 } },
    ],
  ])("is kept out by a stream with no plan yet that %s", async (_how, opening) => {
    const under = await issueThatTouches("src/maps.ts");
    await tellBooks(under, opening);
    expect(await whyKeptOut(under)).toEqual(sharedWithBooks("src/maps.ts"));
  });

  it("is not kept out by a stream that ended, or that names another issue", async () => {
    const under = await issueThatTouches("src/maps.ts");
    await tellBooks(under, planned(["src/**"]), parked("So.", "cancelled"));
    expect(await whyKeptOut(under)).toEqual(NOTHING_KEPT_OUT);
    const other = await issueThatTouches("src/maps.ts");
    await tellBooks(other, { ...opened, intent: "Sell books.\n\nRefs #2" });
    expect(await whyKeptOut(other)).toEqual(NOTHING_KEPT_OUT);
  });

  it("is not kept out by a file that most of the last changes of the trunk touched", async () => {
    const under = await issueThatTouches("docs/all.md");
    await tellBooks(under, planned(["docs/**"]));
    expect(await whyKeptOut(under)).toEqual(sharedWithBooks("docs/all.md"));
    for (let each = 0; each < 5; each += 1) {
      under.app.world.memory.repository.land("docs/all.md", `The page ${each}.\n`);
    }
    expect(await whyKeptOut(under)).toEqual(NOTHING_KEPT_OUT);
  });

  it("is kept out by a file that only changes older than the policy reads touched", async () => {
    const issueOrder = { filesInCommon: { lastChanges: 1 } };
    const policy = PolicySchema.parse({ ...TEST_POLICY, issueOrder });
    const under = await issueThatTouches("docs/all.md");
    await tellBooks(under, planned(["docs/**"]));
    const { repository } = under.app.world.memory;
    for (let each = 0; each < 5; each += 1) repository.land("docs/all.md", `The page ${each}.\n`);
    repository.land("src/pens.ts", "export const pens = 1;\n");
    const { keptOut } = await orderOpenIssues({ ...under.app, policy }, under.project);
    expect(keptOut).toMatchObject([{ why: sharedWithBooks("docs/all.md") }]);
  });
});
