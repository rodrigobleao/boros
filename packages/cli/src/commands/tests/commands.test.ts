import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectConfigSchema, reportOf, runUntilIdle, streamOf } from "@boros/application";
import {
  type FakeEnding,
  FakeInbox,
  TEST_POLICY,
  TEST_PROJECT,
  testApplication,
  waitingRequest,
} from "@boros/application/testing";
import { InstantSchema, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { shortened } from "../../shared/format.ts";
import { overview, RequestSchema, reportLines, submit, tell, work } from "../commands.ts";
import { CLOCK } from "../compose.ts";

const intent = "Sell books in the shop.";
const steps = [{ title: "Add the model", instructions: "Create the book model." }];
const books = StreamIdSchema.parse("books");
const BLOG = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });
const owner = { kind: "person", id: "owner" };

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-commands-"));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

describe("a request as it is written in a file", () => {
  it("is the request that every entry point takes, and a key that boros does not know is left out", () => {
    const written = { intent, stream: "books", steps, priority: "high" };
    expect(RequestSchema.parse(written)).toEqual({ intent, stream: "books", steps });
    expect(RequestSchema.parse({ intent })).toEqual({ intent });
  });

  it("says up to which tier its change enters the trunk by itself, when it names one that there is", () => {
    const written = { intent, steps, autonomy: "T3" };
    expect(RequestSchema.parse(written)).toEqual(written);
    expect(RequestSchema.safeParse({ intent, autonomy: "T4" }).success).toBe(false);
  });

  it("is recorded with the tier it names, as the request of the owner", async () => {
    const app = testApplication({});
    await submit(app, TEST_PROJECT, RequestSchema.parse({ intent, stream: "books", autonomy: "T0" }));
    const reading = await streamOf(app, TEST_PROJECT, books);
    expect(reading?.history.map((event) => [event.body, event.meta.actor])).toEqual([
      [{ type: "StreamOpened", intent, autonomy: "T0" }, owner],
    ]);
  });

  it("brings a script as the instructions of its step", () => {
    const script = { actions: [{ kind: "write", path: "model.txt", content: "a book\n" }] };
    const request = RequestSchema.parse({ intent, steps: [{ title: "Add the model", script }] });
    expect(request.steps).toEqual([{ title: "Add the model", instructions: JSON.stringify(script) }]);
  });

  it("is held to what a plan may be: a title of the length of a title, and at least one step", () => {
    const long = [{ title: "x".repeat(121), instructions: "Create the book model." }];
    expect(RequestSchema.safeParse({ intent, steps: long }).success).toBe(false);
    expect(RequestSchema.safeParse({ intent, steps: [] }).success).toBe(false);
    expect(RequestSchema.safeParse({ intent: "", steps }).success).toBe(false);
  });
});

describe("the orders of the command line", () => {
  it("are its owner's: a request gets a name from boros when it brings none, and a word reaches its stream", async () => {
    const app = testApplication({});
    const asked = await submit(app, TEST_PROJECT, RequestSchema.parse({ intent }));
    expect(asked).toMatchObject({ stream: "id-1", result: { kind: "accepted" } });

    expect(await tell(app, TEST_PROJECT, asked.stream, { type: "CancelStream" })).toMatchObject({
      kind: "accepted",
    });
    const reading = await streamOf(app, TEST_PROJECT, asked.stream);
    expect(reading?.history.map((event) => [event.body.type, event.meta.actor])).toEqual([
      ["StreamOpened", owner],
      ["StreamParked", owner],
    ]);
  });

  it("reach no stream of another project", async () => {
    const app = testApplication({});
    await submit(app, BLOG, RequestSchema.parse({ intent, stream: "books" }));

    expect(await tell(app, TEST_PROJECT, books, { type: "CancelStream" })).toEqual({ kind: "refused" });
    expect((await streamOf(app, BLOG, books))?.state.status).toBe("queued");
  });
});

describe("the overview", () => {
  it("has one line for each stream of the projects of this boros, and none for a stream of another", async () => {
    const app = testApplication({});
    await submit(app, TEST_PROJECT, RequestSchema.parse({ intent, stream: "books", steps }));
    await submit(app, BLOG, RequestSchema.parse({ intent, stream: "posts" }));
    await submit(app, TEST_PROJECT, RequestSchema.parse({ intent, stream: "maps" }));

    expect(await overview(app)).toEqual([
      "books  ready, step 1 of 1, attempt 1  $0.00 spent, forecast $50.00",
      "maps  waiting to be planned",
    ]);
    await work(app, dataDir);
    expect(await overview(app)).toEqual([
      expect.stringMatching(/^books {2}merged at [0-9a-f]{10} {2}\(1 session, /),
      expect.stringMatching(/^maps {2}merged at [0-9a-f]{10} {2}\(2 sessions, /),
    ]);
  });
});

describe("the overview of a stream that reached the trunk", () => {
  it("says that the request already held when its change changed no file, and only the commit otherwise", async () => {
    const app = testApplication({});
    app.world.onChange = (stream) =>
      stream === books ? { paths: [], lines: 0 } : { paths: ["src/maps.ts"], lines: 4 };
    await submit(app, TEST_PROJECT, RequestSchema.parse({ intent, stream: "books", steps }));
    await submit(app, TEST_PROJECT, RequestSchema.parse({ intent, stream: "maps", steps }));
    await runUntilIdle(app);

    expect(await overview(app)).toEqual([
      expect.stringMatching(
        /^books {2}merged at [0-9a-f]{10}: the request already held, nothing was changed {2}\(2 sessions, /,
      ),
      expect.stringMatching(/^maps {2}merged at [0-9a-f]{10} {2}\(1 session, /),
    ]);
  });
});

describe("the overview of a stream whose step keeps failing", () => {
  const strongest = { runtime: "fake", model: "the-strongest" };
  const oneAttempt = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });
  const diagnosed = PolicySchema.parse({
    ...oneAttempt,
    routes: { ...TEST_POLICY.routes, diagnose: strongest },
  });
  const twoSteps = [...steps, { title: "Add the endpoint", instructions: "Expose the books." }];

  it("says that it waits to hear why, at which step, and for which runtime when that one is on hold", async () => {
    const app = testApplication({ policy: diagnosed, clock: CLOCK });
    const until = InstantSchema.parse(Date.now() + 60_000);
    app.world.onRun = ({ step }) =>
      step === 0 ? { kind: "succeeded", summary: "done" } : { kind: "failed", why: "It does not build." };
    app.world.onDiagnose = () => ({ kind: "postponed", until, why: "Out of quota." });
    await submit(app, TEST_PROJECT, RequestSchema.parse({ intent, stream: "books", steps: twoSteps }));

    await work(app, dataDir);
    const waits = `waiting for fake until ${new Date(until).toISOString()}: Out of quota.`;
    expect(await overview(app)).toEqual([
      expect.stringContaining(`books  diagnosing why step 2 of 2 keeps failing, ${waits}  (3 sessions, `),
    ]);
  });

  it("says that it waits for a new plan of what is left, from which step, and for which runtime", async () => {
    const app = testApplication({ policy: oneAttempt, clock: CLOCK });
    const until = InstantSchema.parse(Date.now() + 60_000);
    app.world.onRun = ({ step }) =>
      step === 0 ? { kind: "succeeded", summary: "done" } : { kind: "failed", why: "It does not build." };
    app.world.onReplan = () => ({ kind: "postponed", until, why: "Out of quota." });
    await submit(app, TEST_PROJECT, RequestSchema.parse({ intent, stream: "books", steps: twoSteps }));

    await work(app, dataDir);
    const waits = `waiting for fake until ${new Date(until).toISOString()}: Out of quota.`;
    expect(await overview(app)).toEqual([
      expect.stringContaining(`books  planning again from step 2 of 2, ${waits}  (3 sessions, `),
    ]);
  });
});

describe("the report as a person reads it", () => {
  it("has a line for each rung of the ladder, and one for each contender, in words that count one thing as one", () => {
    const ladder = {
      attempts: { reached: 12, solved: 9 },
      diagnosis: { asked: 4, answered: 3, finished: 1, replanned: 1 },
      rescue: { reached: 3, solved: 1 },
      contenders: [
        { reached: 2, solved: 1 },
        { reached: 1, solved: 0 },
      ],
      replan: { reached: 4, solved: 2 },
    };
    const lines = reportLines({ ...reportOf([]), ladder });
    expect(lines.slice(4, 10)).toEqual([
      "attempts  12 steps tried, 9 finished by the hands that started them",
      "diagnoses 4 asked, 3 answered, 1 step finished after one, 1 went on to a new plan",
      "rescues   3 steps handed to the rescue, 1 finished by it",
      "contender 1  2 steps handed over, 1 finished there",
      "contender 2  1 step handed over, 0 finished there",
      "replans   4 new plans of what was left, 2 carried out to the last step",
    ]);
  });

  it("says one of each thing it counts as one, and has no line for a contender when the policy names none", () => {
    const one = { reached: 1, solved: 1 };
    const diagnosis = { asked: 1, answered: 1, finished: 2, replanned: 2 };
    const ladder = { attempts: one, diagnosis, rescue: one, contenders: [], replan: one };
    const counts = {
      reviewed: 1,
      planned: 1,
      planningsFailed: 1,
      gatesAskedAgain: 1,
      sessionsOnOtherRoute: 1,
      merged: 1,
      sessionsPerMerged: 1,
    };
    expect(reportLines({ ...reportOf([]), ...counts, ladder })).toEqual([
      "streams   0: 1 merged, 0 under way, 0 parked",
      "median    1 session, none yet, none yet, none yet",
      "reviews   1 change read, 0 approved at the first reading",
      "steps     0 committed, 0 at their first run",
      "attempts  1 step tried, 1 finished by the hands that started them",
      "diagnoses 1 asked, 1 answered, 2 steps finished after one, 2 went on to a new plan",
      "rescues   1 step handed to the rescue, 1 finished by it",
      "replans   1 new plan of what was left, 1 carried out to the last step",
      "plans     1 stream planned by boros, 1 planning that gave no plan",
      "gates     1 refusal asked again, 0 of them did not repeat",
      "routes    1 session on another route while their own was held",
      "owner     stepped in 0 times in 0 streams: 0 resumed, 0 let in afterwards, 0 cancelled or stopped; 0 streams reached the trunk without it",
      "rework    0 of 1 merged with no retry and no new plan",
      "clashes   0 of 0 streams retried for a clash with the trunk, which took 0 of 0 retries granted",
      "refusals  0 of 0 streams refused by a gate",
      "cancels   0 of 0 streams cancelled",
      "readings  0 reviews of the whole change: 0 approved, 0 rejected, 0 with no verdict",
      "readings  0 reviews of what changed since an approval: 0 approved, 0 rejected, 0 with no verdict",
      "size      first plan of one step, 0 of 0 streams with a plan: 0 streams, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 0 streams retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 0 streams refused by a gate, 0 of 0 streams cancelled",
      "size      first plan of two steps, 0 of 0 streams with a plan: 0 streams, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 0 streams retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 0 streams refused by a gate, 0 of 0 streams cancelled",
      "size      first plan of three or more steps, 0 of 0 streams with a plan: 0 streams, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 0 streams retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 0 streams refused by a gate, 0 of 0 streams cancelled",
      "looks     0 looks at the evidence, 0 of them asked for work: 0 tokens, $0.00, 0s",
      "spent     0 tokens, $0.00",
    ]);
    expect(reportLines(reportOf([], undefined, 2)).slice(7, 9)).toEqual([
      "contender 1  0 steps handed over, 0 finished there",
      "contender 2  0 steps handed over, 0 finished there",
    ]);
  });

  it("says how many of the streams that merged changed nothing, and nothing of it when none did", () => {
    const merged = { ...reportOf([]), streams: 3, merged: 3 };
    expect(reportLines({ ...merged, mergedChangedNothing: 1 })[0]).toBe(
      "streams   3: 3 merged (1 of them changed nothing: the request already held), 0 under way, 0 parked",
    );
    expect(reportLines(merged)[0]).toBe("streams   3: 3 merged, 0 under way, 0 parked");
  });

  it("says of a parked stream why in a few words, cut with a mark when a run said much more", async () => {
    const app = testApplication({
      policy: PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1, replan: { times: 0 } }),
    });
    app.world.onRun = () => ({ kind: "failed", why: "w".repeat(400) });
    app.world.onAnalyze = () => ({ kind: "failed", why: "the analyst crashed" });
    await submit(app, TEST_PROJECT, RequestSchema.parse({ intent, stream: "books", steps }));
    await work(app, dataDir);
    expect(await overview(app)).toEqual([
      expect.stringContaining(`books  parked: attempts_exhausted. ${"w".repeat(294)} [cut]  (2 sessions, `),
    ]);
    expect(shortened("w".repeat(160), 160)).toBe("w".repeat(160));
    expect(shortened("w".repeat(161), 160)).toBe(`${"w".repeat(154)} [cut]`);
  });
});

describe("working from the command line", () => {
  /** How long the runtime is on hold in the test that sleeps until it takes work again. */
  const HOLD_MS = 200;
  const HOUR_MS = 3_600_000;
  const done: FakeEnding = { kind: "succeeded", summary: "done" };

  it("takes in what is asked outside before it works, and leaves a stream whose runtime is on hold", async () => {
    const inbox = new FakeInbox();
    inbox.ask(TEST_PROJECT, waitingRequest(1, "Sell maps"));
    const app = testApplication({ inbox, clock: CLOCK });
    // No clock is read to see that the work did not wait: the hold lasts an hour, so a work that
    // slept until its end would outlive the time limit of this test.
    const until = InstantSchema.parse(Date.now() + HOUR_MS);
    app.world.onRun = () => ({ kind: "postponed", until, why: "Out of quota." });

    await work(app, dataDir);
    const waits = `waiting for fake until ${new Date(until).toISOString()}: Out of quota.`;
    expect(await overview(app)).toEqual([
      expect.stringContaining(`asked-1  ready, step 1 of 1, attempt 1, ${waits}  (`),
    ]);
    // The runtime was asked for the plan and for the step, and not again after it refused.
    expect(app.world.requests).toHaveLength(2);
  });

  it("sleeps until the runtime takes work again when it is told to wait, and then ends", async () => {
    const app = testApplication({ clock: CLOCK });
    const until = InstantSchema.parse(Date.now() + HOLD_MS);
    app.world.onRun = () =>
      app.world.requests.length > 1 ? done : { kind: "postponed", until, why: "Out of quota." };
    await submit(app, TEST_PROJECT, RequestSchema.parse({ intent, stream: "books", steps }));

    await work(app, dataDir, true);
    expect(await overview(app)).toEqual([expect.stringMatching(/^books {2}merged at /)]);
    expect(app.world.requests).toHaveLength(2);
    expect(Date.now()).toBeGreaterThanOrEqual(until);
  });
});
