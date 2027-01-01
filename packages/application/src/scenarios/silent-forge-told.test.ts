import { InstantSchema, MS_PER_MINUTE, MS_PER_SECOND, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ForgeGaveNoAnswer } from "../gates/remote-checks.ts";
import { ProjectConfigSchema } from "../project/project.ts";
import { nextWake, runUntilIdle } from "../service/run.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../testing/checked-projects.ts";
import { first, second, third } from "../testing/entry-line.ts";
import { directoryOf, TEST_POLICY } from "../testing/fakes.ts";
import { workOverPausesFor } from "../testing/pauses.ts";
import { oneStep, plan, statusOf, stream, tell } from "../testing/requests.ts";
import {
  aboutSilentForgeOf,
  listWordsToldOfSilence,
  readWhatIsToldOfSilence,
  SILENCE_BEFORE_TOLD_MS,
  wordsOfSilence,
  workUntilSilenceIsTold,
} from "../testing/silence-told.ts";
import {
  readPendingEffects,
  shopAtSilentForge,
  shopSilentAt,
  WAITS_FOR_FORGE,
} from "../testing/silent-forge.ts";
import { ofBlog, planInProject } from "../testing/stopped-queues.ts";
import { RecordedTroubles } from "../testing/troubles.ts";

const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;

describe.each(WAITS_FOR_FORGE)("the trouble of a silent forge, in $wait", (waited) => {
  it("is told at the time of the policy and not a moment before, and wakes the work for it", async () => {
    const { app, clock, troubles } = shopSilentAt(waited);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const since = clock.now();
    await workOverPausesFor(app, clock, SILENCE_BEFORE_TOLD_MS - 1);
    await runUntilIdle(app);
    expect(listWordsToldOfSilence(troubles)).toEqual([]);
    expect(await nextWake(app)).toBe(since + SILENCE_BEFORE_TOLD_MS);

    clock.advance(1);
    await runUntilIdle(app);
    expect(readWhatIsToldOfSilence(troubles)).toEqual([wordsOfSilence(since)]);
    expect(troubles.kindOfEachSubject.get(aboutSilentForgeOf("shop"))).toBe("lasting");
    expect(await nextWake(app)).toBe(since + 1980 * MS_PER_SECOND);
  });
});

describe("the trouble of a forge that gives a project no answer", () => {
  it("is told after the minutes that the policy says", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, forgeReads: { tellAfterMinutes: 1 } });
    const { app, clock, checks, troubles } = shopAtSilentForge({ policy });
    checks.fallSilentAt("work");
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const since = clock.now();
    clock.advance(MS_PER_MINUTE - 1);
    await runUntilIdle(app);
    expect(readWhatIsToldOfSilence(troubles)).toEqual([]);
    clock.advance(1);
    await runUntilIdle(app);
    expect(readWhatIsToldOfSilence(troubles)).toEqual([wordsOfSilence(since)]);
  });

  it("is one for all its streams, at the front of the line and behind, in the words of the oldest silence, and in no others later", async () => {
    const { app, clock, checks, troubles } = shopAtSilentForge({ doesTrunkMove: true });
    checks.fallSilentAt("entry");
    await plan(app, first, oneStep);
    await runUntilIdle(app);
    const since = clock.now();
    checks.failureAt = () => new ForgeGaveNoAnswer("Another call got no answer.");
    clock.advance(10 * MS_PER_SECOND);
    for (const id of [second, third]) await plan(app, id, oneStep);
    await runUntilIdle(app);
    const statuses = [first, second, third].map(async (id) => (await statusOf(app, id)).status);
    expect(await Promise.all(statuses)).toEqual(["reverifying", "checking", "checking"]);

    await workOverPausesFor(app, clock, 2 * SILENCE_BEFORE_TOLD_MS);
    await runUntilIdle(app);
    const silences = (await readPendingEffects(app)).map(({ forgeSilence }) => forgeSilence?.since);
    expect(silences).toHaveLength(3);
    expect(new Set(silences)).toEqual(new Set([since, since + 10 * MS_PER_SECOND]));
    expect(readWhatIsToldOfSilence(troubles)).toEqual([wordsOfSilence(since)]);
    expect(listWordsToldOfSilence(troubles)).toEqual([wordsOfSilence(since)]);
    expect(troubles.told).toEqual([]);
  });

  it("is in the words of the oldest silence also when the effect that waits longest fell silent last", async () => {
    const shop = shopAtSilentForge();
    const { app, clock, checks, troubles } = shop;
    checks.fallSilentAt("work");
    for (const id of [first, second]) await plan(app, id, oneStep);
    await runUntilIdle(app);
    const since = clock.now();
    await app.store.transaction(async (tx) => {
      const [longest] = await tx.pendingEffects();
      if (!longest) throw new Error("No effect waits.");
      await tx.recordForgeSilence(longest.id, undefined);
      const later = InstantSchema.parse(since + MS_PER_SECOND);
      await tx.recordForgeSilence(longest.id, { since: later, firstFailure: "Later." });
    });
    await workOverPausesFor(app, clock, 2 * SILENCE_BEFORE_TOLD_MS);
    await runUntilIdle(app);
    expect(await readPendingEffects(app)).toMatchObject([
      { forgeSilence: { firstFailure: "Later." } },
      { forgeSilence: { since } },
    ]);
    expect(listWordsToldOfSilence(troubles)).toEqual([wordsOfSilence(since)]);
  });

  it("is told of each of two projects, from the silence of its own streams", async () => {
    const shop = shopAtSilentForge();
    const { clock, checks, troubles } = shop;
    const blog = ProjectConfigSchema.parse({ ...PROJECT_CHECKED_ONCE_WHOLE, id: "blog" });
    const app = { ...shop.app, projects: directoryOf(shop.project, blog) };
    checks.fallSilentAt("work");
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const since = clock.now();
    clock.advance(MS_PER_SECOND);
    await planInProject(app, blog, ofBlog);
    await runUntilIdle(app);

    await workOverPausesFor(app, clock, SILENCE_BEFORE_TOLD_MS - MS_PER_SECOND);
    await runUntilIdle(app);
    expect(readWhatIsToldOfSilence(troubles, "shop")).toEqual([wordsOfSilence(since)]);
    expect(readWhatIsToldOfSilence(troubles, "blog")).toEqual([]);

    clock.advance(MS_PER_SECOND);
    await runUntilIdle(app);
    expect(readWhatIsToldOfSilence(troubles, "shop")).toEqual([wordsOfSilence(since)]);
    expect(readWhatIsToldOfSilence(troubles, "blog")).toEqual([
      wordsOfSilence(since + MS_PER_SECOND, "blog"),
    ]);
  });

  it("is over once the stream that waited was cancelled", async () => {
    const shop = shopAtSilentForge();
    const { app, checks, troubles } = shop;
    checks.fallSilentAt("work");
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const since = await workUntilSilenceIsTold(shop);
    expect(readWhatIsToldOfSilence(troubles)).toEqual([wordsOfSilence(since)]);
    await tell(app, stream, cancel);
    await runUntilIdle(app);
    expect(readWhatIsToldOfSilence(troubles)).toEqual([]);
  });

  it("is told in the same words by the boros that takes the place of one that died", async () => {
    const shop = shopAtSilentForge();
    const { app, checks, troubles } = shop;
    checks.fallSilentAt("work");
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    await workUntilSilenceIsTold(shop);
    const next = { ...shop.startBoros("second"), troubles: new RecordedTroubles() };
    await runUntilIdle(next);
    expect(listWordsToldOfSilence(next.troubles)).toHaveLength(1);
    expect(listWordsToldOfSilence(next.troubles)).toEqual(listWordsToldOfSilence(troubles));
  });
});
