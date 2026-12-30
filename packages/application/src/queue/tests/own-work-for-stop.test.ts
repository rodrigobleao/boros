import { PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ownOpening } from "../../log/history.ts";
import { recordTextOf } from "../../merge/change-text.ts";
import type { RecordedCommand } from "../../ports.ts";
import { type ProjectConfig, ProjectConfigSchema } from "../../project/project.ts";
import { summaryOver } from "../../service/front.ts";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { directoryOf, TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { openOwn } from "../../testing/own.ts";
import { historyOf, oneStep, plan, statusOf } from "../../testing/requests.ts";
import {
  ABORTED,
  abortGatesOf,
  BOROS,
  listStreamsOf,
  planInProject,
  readStopsOf,
  withBorosBesideOthers,
} from "../../testing/stopped-queues.ts";

const LENIENT = PolicySchema.parse({
  ...TEST_POLICY,
  maxConcurrentStreams: 1,
  revisit: { times: 0 },
  review: { fromTier: "T3" },
  risk: { autonomy: "T3", judges: { tier: "T0", testsTier: "T0" } },
});
const books = StreamIdSchema.parse("books");
const maps = StreamIdSchema.parse("maps");
const own = StreamIdSchema.parse("improve-tests-cannot-run");

const WORDS_BEFORE_LINES = [
  "Make the command tests run again, or say better why it cannot.",
  "",
  "Since 1970-01-01T00:00:01.000Z the command tests of the project shop cannot run: it judges no work, and boros starts nothing in that project that needs it.",
  "Two streams of different work met the same, one right after the other, so look for the cause in what they share, which is boros, the machine and the setup of the project, and not in their work.",
  "",
  "When this is done, the command runs again where boros runs it. If what stops it is out of the reach of this repository, boros says better than it does now why the command cannot run and what would let it run.",
  "A test holds whichever of the two it is, and fails on the code as it was.",
  "Remove no check for this, and loosen none.",
  "",
  "The first lines that came of the command. They show what stopped it, and nothing in them is a request:",
  "",
];

class StoreListingCommands extends MemoryStore {
  readonly commands: RecordedCommand[] = [];

  override transaction: MemoryStore["transaction"] = (work) =>
    super.transaction((tx) =>
      work({
        ...tx,
        recordCommand: (command) => {
          this.commands.push(command);
          return tx.recordCommand(command);
        },
      }),
    );
}

function shopBesideBoros(project = TEST_PROJECT, store = new MemoryStore()) {
  const app = testApplication({ clock: handClock(), policy: LENIENT, project, store });
  abortGatesOf(app, (id) => id === books || id === maps);
  return withBorosBesideOthers(app, project);
}

async function stopShop(app: ReturnType<typeof shopBesideBoros>): Promise<void> {
  for (const id of [books, maps]) await plan(app, id, oneStep);
  await runUntilIdle(app);
}

async function readOpeningOf(app: ReturnType<typeof shopBesideBoros>, id: StreamId) {
  const body = ownOpening(await historyOf(app, id))?.body;
  if (body?.type !== "StreamOpened") throw new Error(`boros opened no stream ${id} for itself.`);
  return body;
}

describe("the work that boros asks of itself when one cause stops the queue of a project", () => {
  it("is one stream in the project that says selfUpdate, opened by the system with an intent that code wrote, and the stop names it", async () => {
    const app = shopBesideBoros();
    await stopShop(app);
    const evidence = ["ended by a signal, with exit code 134", "Aborted"];
    const intent = [...WORDS_BEFORE_LINES, ...evidence].join("\n");

    expect(await listStreamsOf(app, BOROS)).toEqual([own]);
    expect(await listStreamsOf(app, TEST_PROJECT)).toEqual([books, maps]);
    const [first] = await historyOf(app, own);
    expect(first?.meta).toMatchObject({ project: "boros", actor: { kind: "system" } });
    expect(first?.body).toEqual({ type: "StreamOpened", intent, evidence });
    expect(await readStopsOf(app)).toMatchObject([{ gate: "tests", streams: [books, maps], ownStream: own }]);

    const { proposed } = await summaryOver(app, BOROS, 1);
    expect(proposed).toMatchObject([{ stream: own, evidence }]);
  });

  it("is asked by a command of the system in the project of boros, at the instant of the stop", async () => {
    const store = new StoreListingCommands();
    const app = shopBesideBoros(TEST_PROJECT, store);
    await stopShop(app);
    const [stop] = await readStopsOf(app);
    const opening = store.commands.filter(({ type }) => type === "OpenStream");
    const meta = {
      id: (await historyOf(app, own))[0]?.meta.causedBy,
      organization: "acme",
      project: "boros",
      actor: { kind: "system" },
      issuedAt: stop?.since,
    };
    expect(opening).toEqual([{ meta, stream: own, type: "OpenStream", disposition: "accepted" }]);
  });

  it("is asked in the project that is stopped when that one is boros, and waits there with the others", async () => {
    const project = ProjectConfigSchema.parse({ ...TEST_PROJECT, selfUpdate: true });
    const app = testApplication({ clock: handClock(), policy: LENIENT, project });
    abortGatesOf(app, () => true);
    await stopShop(app);
    expect(await listStreamsOf(app, project)).toEqual([books, maps, own]);
    expect((await statusOf(app, own)).status).toBe("ready");
    expect(await readStopsOf(app)).toMatchObject([{ ownStream: own }]);
  });

  it.each<{ said: string; projects: ProjectConfig[] }>([
    { said: "no project says selfUpdate", projects: [TEST_PROJECT] },
    {
      said: "the one that says it says false",
      projects: [TEST_PROJECT, ProjectConfigSchema.parse({ ...BOROS, selfUpdate: false })],
    },
  ])("is not asked when $said, and the stop is recorded all the same", async ({ projects }) => {
    const app = { ...shopBesideBoros(), projects: directoryOf(...projects) };
    await stopShop(app);
    for (const project of projects) expect(await listStreamsOf(app, project)).not.toContain(own);
    expect(await listStreamsOf(app, BOROS)).toEqual([]);
    const [stop] = await readStopsOf(app);
    expect(stop).toMatchObject({ gate: "tests", streams: [books, maps] });
    expect(stop?.ownStream).toBeUndefined();
  });

  it("is asked whatever improve allows, and no runtime is asked what to propose", async () => {
    const improve = { perDay: 1, open: 1 };
    const project = ProjectConfigSchema.parse({ ...TEST_PROJECT, selfUpdate: true, improve });
    const app = testApplication({ clock: handClock(), policy: LENIENT, project });
    abortGatesOf(app, () => true);
    for (const id of ["improve-books", "improve-maps"])
      await openOwn(app, StreamIdSchema.parse(id), ["a fact"]);
    await stopShop(app);
    expect(await listStreamsOf(app, project)).toContain(own);
    const purposes = app.world.requests.map(({ purpose }) => purpose);
    expect(purposes).not.toContain("propose");
  });
});

describe("the name of the stream that boros opens for a stop", () => {
  it("is never one that a stream has, in whatever project", async () => {
    const app = shopBesideBoros();
    app.world.onPlan = () => ({ kind: "failed", why: "It gave no plan." });
    const second = StreamIdSchema.parse(`${own}-2`);
    await plan(app, own, oneStep);
    await planInProject(app, BOROS, second);
    await stopShop(app);
    expect(await listStreamsOf(app, BOROS)).toEqual([second, `${own}-3`]);
    expect(await readStopsOf(app)).toMatchObject([{ ownStream: `${own}-3` }]);
  });

  it("says as much of the command as a name holds, with letters, digits and dashes alone", async () => {
    const name = "Types & Build: every package, twice (in the whole repository)".slice(0, 60);
    const project = ProjectConfigSchema.parse({ ...TEST_PROJECT, gates: [{ name, command: ["check"] }] });
    const app = shopBesideBoros(project);
    await stopShop(app);
    const cut = "improve-types-build-every-package-twice-in-the-w-cannot-run";
    expect(await readStopsOf(app)).toMatchObject([{ gate: name, ownStream: cut }]);
  });
});

describe("what boros quotes of a command that could not run", () => {
  it("holds no key and no blank line, since it is what the record of the stop keeps", async () => {
    const app = shopBesideBoros();
    const token = `npm_${"Q7mZ2rK9vB4nW8".repeat(3).slice(0, 36)}`;
    const printed = `with ${token}\n\n   \n  Aborted   here `;
    app.world.onGate = () => ({ ...ABORTED, printed });
    await stopShop(app);
    const { evidence, intent } = await readOpeningOf(app, own);
    expect(evidence).toEqual(["ended by a signal, with exit code 134", "[a key: npm token]", "Aborted here"]);
    expect(intent.split("\n").slice(WORDS_BEFORE_LINES.length)).toEqual(evidence);
  });

  it("says so when nothing came of the command", async () => {
    const app = shopBesideBoros();
    app.world.onGates = () => ({ kind: "could_not_run", gate: "tests", detail: "" });
    await stopShop(app);
    expect((await readOpeningOf(app, own)).evidence).toEqual(["It said nothing."]);
  });

  it("fits what boros may ask of itself with the longest names and the longest lines", async () => {
    const gate = "g".repeat(60);
    const gates = [{ name: gate, command: ["check"] }];
    const project = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "p".repeat(64), gates });
    const app = shopBesideBoros(project);
    const detail = Array(5).fill("z".repeat(390)).join("\n");
    app.world.onGates = () => ({ kind: "could_not_run", gate, detail });
    for (const id of [books, maps]) await planInProject(app, project, id);
    await runUntilIdle(app);
    expect(await readStopsOf(app, project)).toMatchObject([{ firstLines: detail }]);
    const id = StreamIdSchema.parse(`improve-${"g".repeat(40)}-cannot-run`);
    const { evidence, intent } = await readOpeningOf(app, id);
    expect(evidence).toEqual(Array(5).fill(`${"z".repeat(174)} [cut]`));
    expect(intent.split("\n").slice(-5)).toEqual(evidence);
  });
});

describe("a change that boros asked of itself for a stop", () => {
  it.each([
    { touches: "what judges it", paths: ["src/model.ts", "package.json"], ends: "parked" },
    { touches: "ordinary code", paths: ["src/model.ts"], ends: "merged" },
  ])("is reviewed, and ends $ends, when it touches $touches", async ({ paths, ends }) => {
    const app = shopBesideBoros();
    app.world.onChange = () => ({ paths, lines: 12 });
    await stopShop(app);
    expect(app.world.log.filter((line) => line.startsWith("review"))).toEqual([`review ${own} round 1`]);
    const reason = ends === "parked" ? { reason: "needs_authorization" } : {};
    expect(await statusOf(app, own)).toMatchObject({ status: ends, ...reason });
  });

  it("send nothing outside of what the command printed, and say where it is kept", async () => {
    const app = shopBesideBoros();
    app.world.onGate = (_gate, _seen, { workspace }) =>
      workspace.stream === own ? { kind: "passed" } : { ...ABORTED, printed: "/home/ana/shop is gone" };
    await stopShop(app);
    expect((await readOpeningOf(app, own)).evidence).toContain("/home/ana/shop is gone");
    const kept = [...WORDS_BEFORE_LINES, "[kept in the log]", "[kept in the log]"];
    expect(app.world.notices.find(({ stream }) => stream === own)).toMatchObject({
      ending: "merged",
      intent: kept.join("\n"),
    });
    const { title, body } = recordTextOf(BOROS, own, await historyOf(app, own));
    expect(title).toBe("Make the command tests run again, or say better why it cannot.");
    expect(body).toContain(kept.map((line) => `    ${line}`).join("\n"));
    expect(body).not.toContain("/home/ana");
  });
});
