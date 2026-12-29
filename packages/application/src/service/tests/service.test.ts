import { ActorIdSchema, InstantSchema, MS_PER_DAY, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { subjectThatEnded, subjectThatMayWorkAgain } from "../../log/troubles.ts";
import type { Application } from "../../ports.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { handClock } from "../../testing/clocks.ts";
import { carryingAtMost, workUntilFirstPartRuns } from "../../testing/divided.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { directoryOf } from "../../testing/projects.ts";
import { oneStep, plan, stream, tell } from "../../testing/requests.ts";
import { spoil } from "../../testing/unreadable.ts";
import { type Asker, askForWork, WorkRequestSchema, workUntilTold } from "../front.ts";
import { ServiceSchema, serviceOf, standingOf } from "../service.ts";

const BLOG = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });

const person = (project = TEST_PROJECT): Asker => ({
  project,
  actor: { kind: "person", id: ActorIdSchema.parse("ana") },
});

const asked = (stream: string) =>
  WorkRequestSchema.parse({ intent: "Sell books in the shop.", stream, steps: oneStep });

const work = (app: Application) => workUntilTold(app, { before: () => {}, wait: () => false });

const START_MS = 5_000;
const RUNNING = { version: "0.5.0-test", since: InstantSchema.parse(START_MS) };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

/** A boros of two projects, on a clock that a test moves: two streams of the shop merged, and one parked. */
async function worked() {
  const clock = handClock(START_MS);
  const base = testApplication({ clock });
  const app = { ...base, projects: directoryOf(TEST_PROJECT, BLOG) };
  await askForWork(app, person(), asked("books"));
  await askForWork(app, person(), asked("maps"));
  const pens = (await askForWork(app, person(), asked("pens"))).stream;
  await tell(base, pens, { type: "CancelStream" });
  await work(app);
  return { app, clock };
}

describe("how the work of a project stands", () => {
  it("counts the streams under way, neither merged nor parked, and the ones that reached the trunk in the last days", async () => {
    const { app, clock } = await worked();
    await askForWork(app, person(), asked("inks"));
    await askForWork(app, person(BLOG), asked("posts"));

    expect(await standingOf(app, TEST_PROJECT, 1)).toEqual({ underWay: 1, merged: 2 });
    expect(await standingOf(app, BLOG, 1)).toEqual({ underWay: 1, merged: 0 });
    // A day and a moment later, what reached the trunk is no longer of the last day.
    clock.advance(MS_PER_DAY + 1);
    expect(await standingOf(app, TEST_PROJECT, 1)).toEqual({ underWay: 1, merged: 0 });
    expect(await standingOf(app, TEST_PROJECT, 2)).toEqual({ underWay: 1, merged: 2 });
  });

  it("counts the parts of a stream that was divided, and never that stream", async () => {
    const app = testApplication({ clock: handClock(START_MS), policy: carryingAtMost(2) });
    const { finish } = await workUntilFirstPartRuns(app);
    expect(await standingOf(app, TEST_PROJECT, 1)).toEqual({ underWay: 3, merged: 0 });
    expect(await serviceOf(app, RUNNING, 1)).toMatchObject({ underWay: 3, merged: 0 });

    await finish();
    expect(await standingOf(app, TEST_PROJECT, 1)).toEqual({ underWay: 0, merged: 3 });
    expect(await serviceOf(app, RUNNING, 1)).toMatchObject({ underWay: 0, merged: 3 });
  });

  it("still counts as under way a stream whose log cannot be read", async () => {
    const app = testApplication({ clock: handClock(START_MS) });
    await plan(app, stream, oneStep);
    await spoil(app.store, stream);
    expect(await standingOf(app, TEST_PROJECT, 1)).toEqual({ underWay: 1, merged: 0 });
    expect(await serviceOf(app, RUNNING, 1)).toMatchObject({ underWay: 1, merged: 0 });
  });
});

describe("what a boros that serves says of itself", () => {
  it("says its code, since when it serves, what all its projects are doing and the bounds of its policy", async () => {
    const { app, clock } = await worked();
    await askForWork(app, person(), asked("inks"));
    await askForWork(app, person(BLOG), asked("posts"));
    clock.advance(60_000);

    expect(await serviceOf(app, { ...RUNNING, commit: COMMIT }, 1)).toEqual({
      version: "0.5.0-test",
      commit: COMMIT,
      servingSince: START_MS,
      at: START_MS + 60_000,
      projects: 2,
      underWay: 2,
      merged: 2,
      mergedOverHours: 24,
      policy: { maxConcurrentStreams: 2, autonomy: "T2" },
      troubles: [],
    });
  });

  it("says the troubles that are open, the oldest first, in the words they were told in", async () => {
    const clock = handClock(START_MS);
    const app = testApplication({ clock });
    const asked = subjectThatMayWorkAgain("what is asked of the project shop");
    const away = { words: "\u001b[31mThe forge is away.\u001b[0m", since: InstantSchema.parse(4_000) };
    const lost = { words: "The notice was lost.", since: InstantSchema.parse(3_000) };
    await app.store.transaction((tx) => tx.replaceOpenTroubles(asked, [away]));
    const shownAway = { about: "what is asked of the project shop", ...away };
    expect((await serviceOf(app, RUNNING, 1)).troubles).toEqual([shownAway]);

    await app.store.transaction((tx) => tx.replaceOpenTroubles(subjectThatEnded("the effect e1"), [lost]));
    expect((await serviceOf(app, RUNNING, 1)).troubles).toEqual([
      { about: "the effect e1", ...lost },
      shownAway,
    ]);
    clock.advance(MS_PER_DAY);
    expect((await serviceOf(app, RUNNING, 1)).troubles).toEqual([shownAway]);
  });

  it("names no commit when it could not tell one, and looks as far back as it is told", async () => {
    const { app, clock } = await worked();
    clock.advance(MS_PER_DAY + 1);
    const policy = PolicySchema.parse({
      ...TEST_POLICY,
      maxConcurrentStreams: 5,
      risk: { ...TEST_POLICY.risk, autonomy: "T1" },
    });

    const service = await serviceOf({ ...app, policy }, RUNNING, 2);
    expect(service).toMatchObject({ merged: 2, mergedOverHours: 48, underWay: 0 });
    expect(service.policy).toEqual({ maxConcurrentStreams: 5, autonomy: "T1" });
    expect(service.commit).toBeUndefined();
    expect((await serviceOf(app, RUNNING, 1)).merged).toBe(0);
  });

  it("says how long ago the last pass of the work ended, from the instant the entry point hands in", async () => {
    const { app, clock } = await worked();
    const ended = InstantSchema.parse(clock.now());
    clock.advance(90_000);

    const service = await serviceOf(app, { ...RUNNING, lastPassEndedAt: ended }, 1);
    expect(service).toMatchObject({ at: ended + 90_000, lastPassEndedMsAgo: 90_000 });
    // Read anew at each answer: the same pass, a minute later, ended a minute longer ago.
    clock.advance(60_000);
    expect((await serviceOf(app, { ...RUNNING, lastPassEndedAt: ended }, 1)).lastPassEndedMsAgo).toBe(
      150_000,
    );
  });

  it("leaves out when the last pass ended while none has, and never says one ended after the answer", async () => {
    const { app, clock } = await worked();

    expect(await serviceOf(app, RUNNING, 1)).not.toHaveProperty("lastPassEndedMsAgo");
    expect(await serviceOf(app, { ...RUNNING, lastPassEndedAt: undefined }, 1)).not.toHaveProperty(
      "lastPassEndedMsAgo",
    );
    const later = InstantSchema.parse(clock.now() + 1_000);
    expect((await serviceOf(app, { ...RUNNING, lastPassEndedAt: later }, 1)).lastPassEndedMsAgo).toBe(0);
  });

  it("is what its schema describes, and a commit is one that git names", () => {
    const service = {
      version: "0.5.0-test",
      servingSince: 1,
      at: 2,
      projects: 1,
      underWay: 0,
      merged: 0,
      mergedOverHours: 24,
      policy: { maxConcurrentStreams: 2, autonomy: "T2" },
      troubles: [{ about: "the disk", words: "The disk is short.", since: 1 }],
    };
    expect(ServiceSchema.parse(service)).toEqual(service);
    expect(ServiceSchema.safeParse({ ...service, troubles: undefined }).success).toBe(false);
    expect(ServiceSchema.shape.troubles.description).toBe(
      "What goes wrong and stops no work, the oldest first: each for as long as it lasts, and one with no end to wait for, such as a notice that was given up or a request that this API failed to serve, for a day at the most. `about` names the thing, `since` is when it was first told, or when it last happened for one that is over as soon as it is told, and `words` are the ones it was told in, on one line. They may quote what a program or a server said, so a client takes out what commands a terminal before it prints them in one. The list is empty when nothing goes wrong.",
    );
    expect(ServiceSchema.safeParse({ ...service, troubles: [{ about: "the disk" }] }).success).toBe(false);
    expect(ServiceSchema.safeParse({ ...service, commit: "not-a-commit" }).success).toBe(false);
    expect(ServiceSchema.safeParse({ ...service, underWay: -1 }).success).toBe(false);
    expect(ServiceSchema.safeParse({ ...service, mergedOverHours: 0 }).success).toBe(false);
    expect(ServiceSchema.parse({ ...service, lastPassEndedMsAgo: 0 })).toEqual({
      ...service,
      lastPassEndedMsAgo: 0,
    });
    expect(ServiceSchema.safeParse({ ...service, lastPassEndedMsAgo: -1 }).success).toBe(false);
    expect(ServiceSchema.safeParse({ ...service, lastPassEndedMsAgo: 1.5 }).success).toBe(false);
    expect(ServiceSchema.safeParse({ ...service, policy: { maxConcurrentStreams: 2 } }).success).toBe(false);
  });
});
