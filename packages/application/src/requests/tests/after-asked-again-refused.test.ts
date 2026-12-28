import { ActorIdSchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { propose } from "../../improve/propose.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { type Asker, askForWork, WorkRequestSchema } from "../../service/front.ts";
import { takeIn } from "../../service/inbox.ts";
import { runUntilIdle, startReadyStreams } from "../../service/run.ts";
import {
  applicationThatKeepsCommands,
  askStreamAfter,
  eventTypesOf,
  named,
  waiting,
} from "../../testing/after.ts";
import { TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { FakeInbox, waitingRequest } from "../../testing/inbox.ts";
import { id, measured, PARKED, proposal } from "../../testing/proposing.ts";
import { historyOf, oneStep, plan, statusOf, tell } from "../../testing/requests.ts";
import { spoil } from "../../testing/unreadable.ts";

const again = StreamIdSchema.parse("named-again");
const further = StreamIdSchema.parse("waits-for-the-waiting");
const other = StreamIdSchema.parse("named-beside-it");
const intent = "Sell books, as asked before.";
const cancel = { type: "CancelStream", why: "The setup was broken." } as const;

const askerIn = (project = TEST_PROJECT): Asker => ({
  project,
  actor: { kind: "person", id: ActorIdSchema.parse("bia") },
});
const BLOG = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });
const ELSEWHERE = ProjectConfigSchema.parse({ ...TEST_PROJECT, organization: "elsewhere" });

const askAgain = (app: TestApplication, replaces: StreamId, after: StreamId[] = []) => {
  const names = after.length === 0 ? {} : { after };
  return askForWork(
    app,
    askerIn(),
    WorkRequestSchema.parse({ intent, stream: again, steps: oneStep, replaces, ...names }),
  );
};

async function expectRefusedWithNothingRecorded(
  { app, store, commands }: ReturnType<typeof applicationThatKeepsCommands>,
  asked: { readonly replaces: StreamId; readonly after?: StreamId[] },
  refusal: Awaited<ReturnType<typeof askAgain>>["result"],
): Promise<void> {
  const eventsBefore = [...store.allEvents()];
  commands.length = 0;
  expect(await askAgain(app, asked.replaces, asked.after)).toStrictEqual({ stream: again, result: refusal });
  expect(commands).toEqual([]);
  expect(store.allEvents()).toStrictEqual(eventsBefore);
}

describe("the field replaces of a request", () => {
  it("is the name of one stream, and may be left out", () => {
    const isTaken = (replaces: unknown) => WorkRequestSchema.safeParse({ intent, replaces }).success;
    expect(isTaken("named-first")).toBe(true);
    expect(isTaken(undefined)).toBe(true);
    for (const wrong of ["", "named first", ["named-first"], 1]) expect(isTaken(wrong)).toBe(false);
    expect(WorkRequestSchema.parse({ intent })).toStrictEqual({ intent });
  });
});

describe("a request that replaces a stream it may not replace", () => {
  it.each([
    { which: "does not exist", project: undefined },
    { which: "is of another project", project: BLOG },
    { which: "is of another organization", project: ELSEWHERE },
  ])("is refused as not found, with the name, when that one $which", async ({ project }) => {
    const kept = applicationThatKeepsCommands();
    if (project !== undefined) {
      await askForWork(
        kept.app,
        askerIn(project),
        WorkRequestSchema.parse({ intent, stream: named, steps: oneStep }),
      );
      await tell(kept.app, named, cancel);
    }
    await expectRefusedWithNothingRecorded(
      kept,
      { replaces: named },
      { kind: "replaced_not_found", name: named },
    );
  });

  it.each([
    { which: "waits for its start", status: "ready", reach: async () => {} },
    {
      which: "is at work",
      status: "running",
      reach: (app: TestApplication) => startReadyStreams(app),
    },
    { which: "is in the trunk", status: "merged", reach: (app: TestApplication) => runUntilIdle(app) },
    {
      which: "was parked for another reason than a cancel",
      status: "parked",
      reach: async (app: TestApplication) => {
        app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "1 failed" });
        await runUntilIdle(app);
      },
    },
    {
      which: "has a log that cannot be read",
      status: undefined,
      reach: (app: TestApplication) => spoil(app.store, named),
    },
  ])("is refused as not cancelled, with the name, when that one $which", async ({ status, reach }) => {
    const kept = applicationThatKeepsCommands();
    await plan(kept.app, named, oneStep);
    await reach(kept.app);
    if (status !== undefined) expect((await statusOf(kept.app, named)).status).toBe(status);
    await expectRefusedWithNothingRecorded(
      kept,
      { replaces: named },
      { kind: "replaced_not_cancelled", name: named },
    );
  });

  it("is refused for a name in after that is no other stream with the words of that field alone", async () => {
    const kept = applicationThatKeepsCommands();
    await plan(kept.app, named, oneStep);
    await tell(kept.app, named, cancel);
    const nowhere = StreamIdSchema.parse("nowhere");
    await expectRefusedWithNothingRecorded(
      kept,
      { replaces: named, after: [nowhere] },
      { kind: "after_refused", name: nowhere },
    );
  });
});

describe("a request that would come after a stream that waits on the one it replaces", () => {
  async function askThreeInLineCancellingFirst() {
    const kept = applicationThatKeepsCommands();
    const { app } = kept;
    await plan(app, other, oneStep);
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [named]);
    await askStreamAfter(app, further, [waiting]);
    await tell(app, named, cancel);
    return kept;
  }

  it.each([
    { which: "the one replaced itself", after: [other, named], refused: named },
    { which: "one that waits on it", after: [other, waiting, further], refused: waiting },
    { which: "one that waits on it through another", after: [further], refused: further },
  ])("is refused with the first such name when it names $which", async ({ after, refused }) => {
    const refusal = { kind: "cycle_refused", name: refused, replaced: named } as const;
    const kept = await askThreeInLineCancellingFirst();
    await expectRefusedWithNothingRecorded(kept, { replaces: named, after }, refusal);
    await startReadyStreams(kept.app);
    await expectRefusedWithNothingRecorded(kept, { replaces: named, after }, refusal);
  });

  it("is refused also when the one in between was cancelled before it started, since it may go on", async () => {
    const kept = await askThreeInLineCancellingFirst();
    await tell(kept.app, further, cancel);
    await expectRefusedWithNothingRecorded(
      kept,
      { replaces: named, after: [further] },
      { kind: "cycle_refused", name: further, replaced: named },
    );
  });

  it("is taken once that one waits on another in its place", async () => {
    const { app } = await askThreeInLineCancellingFirst();
    expect((await askAgain(app, named)).result.kind).toBe("accepted");
    await tell(app, again, cancel);

    const asked = { intent, stream: "last", steps: oneStep };
    const askLast = async (after: StreamId[], replaces: StreamId) =>
      (await askForWork(app, askerIn(), WorkRequestSchema.parse({ ...asked, after, replaces }))).result;
    expect(await askLast([waiting], again)).toEqual({
      kind: "cycle_refused",
      name: waiting,
      replaced: again,
    });
    expect((await askLast([waiting], named)).kind).toBe("accepted");
  });
});

describe("a request that replaces a stream under a name that another stream has", () => {
  it("opens nothing and moves no stream that waits", async () => {
    const app = testApplication({});
    await plan(app, named, oneStep);
    await plan(app, again, oneStep);
    await askStreamAfter(app, waiting, [named]);
    await tell(app, named, cancel);

    expect((await askAgain(app, named)).result).toMatchObject({ kind: "rejected" });
    expect(await eventTypesOf(app, waiting)).toEqual(["StreamPlanned"]);
  });
});

describe("what boros takes in from an issue, or asks of itself", () => {
  it("replaces no stream, whatever the issue or the proposal says", async () => {
    const inbox = new FakeInbox();
    const issue = { ...waitingRequest(1, "Sell books again", '"replaces": "named-first"'), replaces: named };
    inbox.ask(TEST_PROJECT, issue);
    const asked = testApplication({ inbox });
    await plan(asked, named, oneStep);
    await askStreamAfter(asked, waiting, [named]);
    await tell(asked, named, cancel);
    expect(await takeIn(asked, TEST_PROJECT)).toEqual({ opened: [issue.stream], problems: [] });
    expect(await eventTypesOf(asked, waiting)).toEqual(["StreamPlanned"]);

    const broken = id("broken");
    const { app, project } = await measured({}, [{ ...proposal("mended", [PARKED]), replaces: broken }]);
    await askStreamAfter(app, waiting, [broken]);
    await tell(app, broken, cancel);
    const before = await historyOf(app, waiting);
    expect((await propose(app, project)).opened).toEqual([id("improve-mended")]);
    expect(await historyOf(app, waiting)).toStrictEqual(before);
  });
});
