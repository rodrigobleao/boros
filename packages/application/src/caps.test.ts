import { MS_PER_WEEK, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "./project.ts";
import { nextWake, runUntilIdle } from "./run.ts";
import { handClock } from "./testing/clocks.ts";
import { TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { oneStep, plan, statusOf } from "./testing/requests.ts";

const id = (name: string) => StreamIdSchema.parse(name);

/** A project that may spend a cent and a half in seven days. Each run of the tests costs one cent. */
const capped = ProjectConfigSchema.parse({ ...TEST_PROJECT, weeklyBudgetUsd: 0.015 });

describe("a project that may spend only so much in seven days", () => {
  it("starts nothing more once that is spent, and lets what is under way go on to the trunk", async () => {
    const clock = handClock(1_000);
    const app = testApplication({ project: capped, clock });
    for (const name of ["one", "two", "three"]) await plan(app, id(name), oneStep);
    await runUntilIdle(app);

    // The first run left the project under its cap, so the second stream started. Then it was over.
    expect((await statusOf(app, id("one"))).status).toBe("merged");
    expect((await statusOf(app, id("two"))).status).toBe("merged");
    expect(await statusOf(app, id("three"))).toMatchObject({ status: "ready", step: 0, attempt: 1 });
    expect(app.world.log.filter((line) => line.startsWith("run"))).toHaveLength(2);
  });

  it("goes on by itself when enough of what it spent is more than seven days old", async () => {
    const clock = handClock(1_000);
    const app = testApplication({ project: capped, clock });
    for (const name of ["one", "two", "three"]) await plan(app, id(name), oneStep);
    await runUntilIdle(app);

    const wake = await nextWake(app);
    expect(wake).toBe(1_000 + MS_PER_WEEK);

    clock.advance(MS_PER_WEEK - 1);
    await runUntilIdle(app);
    expect((await statusOf(app, id("three"))).status).toBe("ready");

    clock.advance(1);
    await runUntilIdle(app);
    expect((await statusOf(app, id("three"))).status).toBe("merged");
    expect(await nextWake(app)).toBeUndefined();
  });

  it("is not waited for when none of its streams has anything to start", async () => {
    const app = testApplication({ project: capped, clock: handClock(1_000) });
    for (const name of ["one", "two"]) await plan(app, id(name), oneStep);
    await runUntilIdle(app);
    expect(await nextWake(app)).toBeUndefined();
  });
});

describe("a project with no cap of its own", () => {
  it("is held by nothing but the budget of each stream", async () => {
    const app = testApplication({ clock: handClock(1_000) });
    for (const name of ["one", "two", "three"]) await plan(app, id(name), oneStep);
    await runUntilIdle(app);
    expect((await statusOf(app, id("three"))).status).toBe("merged");
  });
});
