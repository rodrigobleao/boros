import { describe, expect, it } from "vitest";
import { StreamIdSchema } from "../../shared/ids.ts";
import type { Instant } from "../../shared/instant.ts";
import type { Hold, StreamState } from "../../state/state.ts";
import { READING, UNTIL } from "../../testing/sessions-that-read.ts";
import { planned } from "../../testing/telling.ts";
import { apply, instantAt } from "../../testing/walk.ts";
import { heldUntil, holdsInForce, holdsOf, placesHeld, selectStartable } from "../schedule.ts";

const ID = StreamIdSchema.parse("gave-its-place");
const OTHER = StreamIdSchema.parse("another");
const NOW = instantAt(5);
const holdOf = (runtime: string): Hold => ({ runtime, until: UNTIL, why: "Out of quota." });

describe.each(READING)("the start of $session that gave its place", ({ limits, giving, gave, work }) => {
  const besideHolds = (state: StreamState, held: Hold[]) => [
    { id: ID, state },
    { id: OTHER, state: { ...Object(planned(limits)), otherHolds: held } },
  ];
  const chosen = (state: StreamState, held: Hold[] = [], now: Instant = NOW) =>
    selectStartable(besideHolds(state, held), limits, now).includes(ID);

  it("is chosen once the place was given, and not while it is being given", () => {
    expect(chosen(giving)).toBe(false);
    expect(chosen(gave)).toBe(true);
  });

  it("frees the place that its session held", () => {
    const placesOf = (state: StreamState) => placesHeld([{ id: ID, state }], limits, NOW, new Set([ID]));
    expect(placesOf(giving)).not.toEqual(placesOf(gave));
    expect(placesOf(gave)).toEqual(placesOf(planned(limits)));
  });

  it("waits while every route of its role is held, and starts on one that takes work", () => {
    const runtimes = [
      "planner",
      "claude",
      "codex",
      "fake",
      "other-family",
      Object(gave).route?.runtime,
      Object(gave).reviewer?.runtime,
    ];
    const everyRoute = runtimes.filter((runtime) => runtime !== undefined).map(holdOf);
    expect(chosen(gave, everyRoute)).toBe(false);
    expect(chosen(gave, everyRoute, UNTIL)).toBe(true);
    const streams = besideHolds(gave, []);
    const [started] = apply(gave, { type: "StartWork", held: holdsInForce(streams, NOW) }, limits).events;
    if (started?.type !== "PlaceTakenAgain") throw new Error(`The start gave ${started?.type}.`);
    expect(started.work).toBe(work);
    expect(heldUntil(holdsOf(streams), started.route, NOW)).toBeUndefined();
  });
});
