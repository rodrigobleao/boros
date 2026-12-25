import { MS_PER_DAY, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { MAX_EVIDENCE_CHARS } from "./evidence.ts";
import { runUntilIdle } from "./run.ts";
import { handClock } from "./testing/clocks.ts";
import { testApplication } from "./testing/fakes.ts";
import { finding, measured, RESCUING } from "./testing/measuring.ts";
import { open } from "./testing/requests.ts";

const id = (name: string) => StreamIdSchema.parse(name);
const DAY_30 = 30 * MS_PER_DAY;

/** What the planner of every stream of the installation took for granted: eight things, each a line of some length. */
const taken = (stream: string) =>
  Array.from(
    { length: 8 },
    (_, index) => `${stream} takes for granted, where the request did not say, the thing ${index}.`,
  );

/**
 * A week of work shaped like the one of a real installation: thirteen streams that boros planned,
 * each with what its planner took for granted, a few gates that refused, reviews that found
 * problems in two files, a run that passed its time, a rescue, a park, and a change that ended
 * above what its request lets into the trunk, which is no fact: nothing went wrong in it.
 */
async function anInstallation() {
  const clock = handClock(DAY_30 + 5_000);
  const app = testApplication({ policy: RESCUING, clock });
  const { world } = app;
  const rounds = new Map<string, number>();
  /** The gate that refuses the work of a stream, and for how many rounds. */
  const refusing: Record<string, readonly [string, number]> = {
    s01: ["mutation", 2],
    s02: ["mutation", 2],
    s03: ["mutation", 2],
    s04: ["verify", 2],
    s09: ["mutation", 99],
    s10: ["verify", 4],
  };
  world.onGates = ({ workspace }) => {
    const round = (rounds.get(workspace.stream) ?? 0) + 1;
    rounds.set(workspace.stream, round);
    const [gate, times] = refusing[workspace.stream] ?? ["none", 0];
    return round <= times
      ? { kind: "failed", gate, detail: `${workspace.stream}: 1 wrong change\nwent unnoticed` }
      : { kind: "passed" };
  };
  world.onRun = ({ workspace, attempt }) => {
    clock.advance(180_000);
    return workspace.stream === "s06" && attempt === 1
      ? { kind: "failed", why: "The run passed its time limit of 30 minutes." }
      : { kind: "succeeded", summary: "done" };
  };
  world.onChange = (stream) => {
    if (stream === "s05") return { paths: [".env.production"], lines: 1 };
    return { paths: ["s07", "s08"].includes(stream) ? ["package.json"] : ["src/model.ts"], lines: 12 };
  };
  world.onReview = ({ workspace, attempt }) => {
    const both = finding("packages/a.ts", `${workspace.stream} forgets the empty list.`);
    const second = finding("packages/b.ts", "An error is swallowed.");
    const findings = workspace.stream === "s08" ? [both, second] : [both];
    return ["s07", "s08"].includes(workspace.stream) && attempt === 1
      ? { verdict: "reject", findings }
      : { verdict: "approve", findings: [] };
  };
  world.onPlan = ({ workspace }) => ({
    steps: [{ title: "Do the work", instructions: "Do it." }],
    assumptions: taken(workspace.stream),
  });
  for (let stream = 1; stream <= 13; stream++) await open(app, id(`s${String(stream).padStart(2, "0")}`));
  await runUntilIdle(app);
  return measured(app);
}

/** The kind of each fact, which is its first word, each kind once, in the order of the text. */
function kindsOf(facts: readonly string[]): string[] {
  return [...new Set(facts.map((fact) => fact.slice(0, fact.indexOf(":"))))];
}

describe("what boros measured in a week of work like the one of a real installation", () => {
  it("names each park, each gate that refused and each file of a finding before anything else", async () => {
    const { facts } = await anInstallation();

    expect(facts.slice(0, 5)).toEqual([
      "parked: s09, attempts_exhausted » 1 time. The last time: The gate mutation failed. It reported: s09: 1 wrong change went unnoticed",
      "gate: mutation » refused work 6 times in 4 streams. The last time: s09: 1 wrong change went unnoticed",
      "gate: verify » refused work 3 times in 2 streams. The last time: s10: 1 wrong change went unnoticed",
      "review: packages/a.ts » 2 findings in 2 streams. The last one: s08 forgets the empty list.",
      "review: packages/b.ts » 1 finding in 1 stream. The last one: An error is swallowed.",
    ]);
  });

  it("has every kind of fact that the log holds, within its size, and of what planners took for granted a few lines", async () => {
    const { facts, text, signals } = await anInstallation();

    expect(kindsOf(facts)).toEqual([
      "parked",
      "gate",
      "review",
      "ladder",
      "long",
      "again",
      "numbers",
      "assumed",
    ]);
    expect(text.length).toBeLessThanOrEqual(MAX_EVIDENCE_CHARS);
    expect(text).not.toContain("did not fit");
    expect(facts.filter((fact) => fact.startsWith("ladder: "))).toEqual([
      "ladder: s09 » was handed to the rescue, and is parked, attempts_exhausted",
      "ladder: s10 » was handed to the rescue, and is merged",
    ]);
    expect(facts).toContain(
      "again: a run ended without its work: The run passed its time limit of 30 minutes. » 1 time in 1 stream",
    );
    // The sessions of the fake runtime say they took no time: the minutes of work are rounds of gates, each counted from the event before it.
    expect(facts.filter((fact) => fact.startsWith("long: "))).toEqual([
      "long: s07 » took 5 sessions and 0 minutes for 1 step after a wait of 45 minutes, and is merged",
      "long: s08 » took 5 sessions and 3 minutes for 1 step after a wait of 45 minutes, and is merged",
      "long: s09 » took 4 sessions and 0 minutes for 1 step after a wait of 60 minutes, and is parked",
      "long: s10 » took 4 sessions and 3 minutes for 1 step after a wait of 63 minutes, and is merged",
    ]);
    // The first thing that the planner of each troubled stream took for granted, and then the second of the first two.
    expect(facts.slice(-6)).toEqual([
      ...["s07", "s08", "s09", "s10"].map(
        (stream) => `assumed: ${stream}: ${taken(stream)[0]} » its planner took this for granted`,
      ),
      `assumed: s07: ${taken("s07")[1]} » its planner took this for granted`,
      `assumed: s08: ${taken("s08")[1]} » its planner took this for granted`,
    ]);
    expect(facts.join("\n")).not.toContain("s05");
    expect(signals).toBe(facts.length - 6 - 4);
  });

  it("is the same text for the same log", async () => {
    expect(await anInstallation()).toEqual(await anInstallation());
  });

  it("takes what a planner took for granted for a lead only where the stream was parked, sent back by a review or rescued", async () => {
    const { facts } = await anInstallation();
    const all = (await anInstallation()).text;

    // Of thirteen streams, each with eight such things, only four had something go wrong after their plan.
    expect(facts.filter((fact) => fact.startsWith("assumed: "))).toHaveLength(6);
    expect(all).not.toContain("assumed: s01");
    expect(all).not.toContain("assumed: s13");
  });
});
