import { InstantSchema, MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "./ports.ts";
import { ProjectConfigSchema } from "./project.ts";
import { runUntilIdle } from "./run.ts";
import { FakeChecks } from "./testing/checks.ts";
import { handClock, sequentialIds } from "./testing/clocks.ts";
import { DONE } from "./testing/endings.ts";
import { FakeWorld, TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { runPastPauses } from "./testing/pauses.ts";
import { historyOf, oneStep, plan, stream, until } from "./testing/requests.ts";
import {
  changeOfNamedTier,
  READ_AGAIN_POLICY,
  SECOND_READER,
  secondReadingsAskedOf,
  workUntilReadingIsAsked,
} from "./testing/second-readings.ts";

const remote = { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] };
const project = ProjectConfigSchema.parse({ ...TEST_PROJECT, remote, checks: { repository: "acme/shop" } });
const HOLD_MS = 30 * MS_PER_MINUTE;

function applicationThatReadsBoth() {
  const [clock, world, checks] = [handClock(), new FakeWorld(), new FakeChecks()];
  world.onChange = changeOfNamedTier;
  world.remembers = false;
  const app = testApplication({ clock, world, checks, project, policy: READ_AGAIN_POLICY });
  return { ...app, clock };
}

function readingsIn(history: readonly StoredEvent[]) {
  const types = history.map(({ body }) => body.type);
  return types.filter((type) => type === "TrunkPassed" || type.startsWith("SecondReadingRec"));
}

describe("a stream whose change is read again and whose trunk is read, once it entered the trunk", () => {
  it("has its change read first, so that no place is kept while the checks at the remote run", async () => {
    const app = applicationThatReadsBoth();
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(readingsIn(await historyOf(app, stream))).toEqual(["SecondReadingRecorded", "TrunkPassed"]);
    expect(app.world.notices).toHaveLength(1);
  });

  it("has its trunk read while the second reader is on hold, and its change once that hold ends", async () => {
    const app = applicationThatReadsBoth();
    const resetsAt = InstantSchema.parse(app.clock.now() + HOLD_MS);
    app.world.onReview = ({ route }) =>
      route.runtime === SECOND_READER.runtime && app.clock.now() < resetsAt
        ? { kind: "postponed", why: "out of quota", until: resetsAt }
        : { verdict: "approve", findings: [] };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(readingsIn(await historyOf(app, stream))).toEqual(["TrunkPassed"]);

    app.clock.advance(HOLD_MS);
    await runUntilIdle(app);
    expect(readingsIn(await historyOf(app, stream))).toEqual(["TrunkPassed", "SecondReadingRecorded"]);
  });

  it("has its change read while the notice of its merge waits for its next try, behind which its trunk waits", async () => {
    const app = applicationThatReadsBoth();
    let refusals = 1;
    app.world.onNotice = () => {
      if (refusals-- > 0) throw new Error("The address of the notices is away.");
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(readingsIn(await historyOf(app, stream))).toEqual(["SecondReadingRecorded"]);
    expect(app.world.notices).toEqual([]);

    await runPastPauses(app, app.clock);
    expect(readingsIn(await historyOf(app, stream))).toEqual(["SecondReadingRecorded", "TrunkPassed"]);
    expect(app.world.notices).toHaveLength(1);
  });

  it("has its merge told and its trunk read in no place, while its change waits for the one that an older stream holds", async () => {
    const [older, younger] = [StreamIdSchema.parse("older"), StreamIdSchema.parse("younger")];
    const [store, world, checks] = [new MemoryStore(), new FakeWorld(), new FakeChecks()];
    const parts = { store, world, checks, project };
    world.onChange = changeOfNamedTier;
    const two = testApplication({ ...parts, policy: READ_AGAIN_POLICY, ids: sequentialIds("two") });
    await plan(two, older, oneStep);
    await plan(two, younger, oneStep);
    await workUntilReadingIsAsked(two, younger);

    const onePlace = PolicySchema.parse({ ...READ_AGAIN_POLICY, maxConcurrentStreams: 1 });
    const one = testApplication({ ...parts, policy: onePlace, ids: sequentialIds("one") });
    let readingsWhileOlderRan: string[] = [];
    let noticesWhileOlderRan: string[] = [];
    world.onRun = async () => {
      await until(async () => readingsIn(await historyOf(one, younger)).length > 0);
      readingsWhileOlderRan = readingsIn(await historyOf(one, younger));
      noticesWhileOlderRan = world.notices.map((notice) => notice.stream);
      return DONE;
    };
    await runUntilIdle(one);

    expect(readingsWhileOlderRan).toEqual(["TrunkPassed"]);
    expect(noticesWhileOlderRan).toEqual([younger]);
    expect(secondReadingsAskedOf(one)).toHaveLength(2);
  });
});
