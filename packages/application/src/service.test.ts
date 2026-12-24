import { ActorIdSchema, InstantSchema, MS_PER_DAY, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type Asker, askForWork, WorkRequestSchema, workUntilTold } from "./front.ts";
import type { Application } from "./ports.ts";
import { ProjectConfigSchema } from "./project.ts";
import { ServiceSchema, serviceOf, standingOf } from "./service.ts";
import { handClock } from "./testing/clocks.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { directoryOf } from "./testing/projects.ts";
import { oneStep, tell } from "./testing/requests.ts";
import { recordTelling } from "./troubles-kept.ts";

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

  it("says the troubles that are open, the one told first first, and none once the days of the policy passed", async () => {
    const { app, clock } = await worked();
    await recordTelling(app, "the readings of what is asked", ["GitHub answered 401."]);
    clock.advance(60_000);
    await recordTelling(app, "the quota of claude", ["Claude Code is not signed in."]);
    clock.advance(60_000);
    await recordTelling(app, "the readings of what is asked", ["GitHub answered 401."]);

    expect((await serviceOf(app, RUNNING, 1)).troubles).toEqual([
      {
        about: "the readings of what is asked",
        words: "GitHub answered 401.",
        firstTold: START_MS,
        lastTold: START_MS + 120_000,
      },
      {
        about: "the quota of claude",
        words: "Claude Code is not signed in.",
        firstTold: START_MS + 60_000,
        lastTold: START_MS + 60_000,
      },
    ]);
    // The second, told no more for the days of the policy, is over; the first was told since.
    clock.advance(app.policy.troubles.forgetAfterDays * MS_PER_DAY - 60_000);
    expect((await serviceOf(app, RUNNING, 1)).troubles.map(({ about }) => about)).toEqual([
      "the readings of what is asked",
    ]);
    await recordTelling(app, "the readings of what is asked", []);
    expect((await serviceOf(app, RUNNING, 1)).troubles).toEqual([]);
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
      troubles: [{ about: "the quota of claude", words: "Not signed in.", firstTold: 1, lastTold: 2 }],
    };
    expect(ServiceSchema.parse(service)).toEqual(service);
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
    const told = { about: "the quota of claude", words: "Not signed in.", firstTold: 1 };
    expect(ServiceSchema.safeParse({ ...service, troubles: [told] }).success).toBe(false);
    expect(ServiceSchema.safeParse({ ...service, troubles: [{ ...told, lastTold: -1 }] }).success).toBe(
      false,
    );
    expect(ServiceSchema.safeParse({ ...service, troubles: undefined }).success).toBe(false);
  });
});
