import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { NO_REPLAN_POLICY } from "../../testing/fakes.ts";
import { measured, opened, PARKED, proposal, START_MS } from "../../testing/proposing.ts";
import { propose } from "../propose.ts";

const proposer = { runtime: "fake", model: "the-proposer" };
const standIn = { runtime: "fake", model: "the-stand-in" };

const withProposer = (route: object) =>
  PolicySchema.parse({ ...NO_REPLAN_POLICY, routes: { ...NO_REPLAN_POLICY.routes, propose: route } });

/**
 * A proposer whose own model is held for a minute, and that proposes one stream on any other. With
 * no model, the runtime holds all of its models.
 */
async function heldProposer(route: object, model: string | null = proposer.model) {
  const looked = await measured({ perDay: 6, open: 4 }, [], withProposer(route));
  const until = START_MS + 60_000;
  looked.app.world.onPropose = (request) =>
    request.route.model === proposer.model
      ? { kind: "postponed", why: "You've hit your limit", until, ...(model === null ? {} : { model }) }
      : { proposals: [proposal("one", [PARKED])] };
  const routes = () => looked.asked().map((request) => [request.route, request.attempt]);
  return { ...looked, routes };
}

describe("a look at a project whose proposer is held for the limit of its model", () => {
  it("asks the route that the proposer names to use while it is held, in the same round", async () => {
    const { app, project, routes } = await heldProposer({ ...proposer, whileHeld: standIn });
    expect(await propose(app, project)).toEqual(opened("improve-one"));
    expect(routes()).toEqual([
      [proposer, 1],
      [standIn, 2],
    ]);
  });

  it("ends the round as before when the proposer names no such route, or the runtime held another model", async () => {
    const waiting = { opened: [], problems: ["No proposal was made. You've hit your limit"] };
    const alone = await heldProposer(proposer);
    expect(await propose(alone.app, alone.project)).toEqual(waiting);
    expect(alone.routes()).toEqual([[proposer, 1]]);

    const another = await heldProposer({ ...proposer, whileHeld: standIn }, "another-model");
    expect(await propose(another.app, another.project)).toEqual(waiting);
    expect(await propose(another.app, another.project)).toEqual(waiting);
    expect(another.routes()).toEqual([[proposer, 1]]);
  });

  it("asks its own route again, once its hold is over, when the runtime held all of its models", async () => {
    const { app, project, clock, routes } = await heldProposer({ ...proposer, whileHeld: standIn }, null);
    const waiting = { opened: [], problems: ["No proposal was made. You've hit your limit"] };
    expect(await propose(app, project)).toEqual(waiting);
    clock.advance(60_000);
    expect(await propose(app, project)).toEqual(waiting);
    expect(routes()).toEqual([
      [proposer, 1],
      [proposer, 2],
    ]);
  });

  it("asks its own route first again in the next round, and the other one only once that one refuses", async () => {
    const { app, project, routes } = await heldProposer({ ...proposer, whileHeld: standIn });
    await propose(app, project);
    await propose(app, project);
    expect(routes()).toEqual([
      [proposer, 1],
      [standIn, 2],
      [proposer, 1],
      [standIn, 2],
    ]);
  });
});

/** What a runtime says when it cannot take the work for a while: the model held, when it says one, and until when. */
type Refusal = { readonly model?: string; readonly forMs?: number };

/** A round whose runs end as listed, in order, and that proposes one stream after them. A word is a run that failed. */
async function roundOf(route: object, ...endings: (Refusal | string)[]) {
  const looked = await measured({ perDay: 6, open: 4 }, [], withProposer(route));
  looked.app.world.onPropose = ({ attempt }) => {
    const ending = endings[attempt - 1];
    if (ending === undefined) return { proposals: [proposal("one", [PARKED])] };
    if (typeof ending === "string") return { kind: "failed", why: ending };
    const { model, forMs } = ending;
    const until = forMs === undefined ? {} : { until: START_MS + forMs };
    return { kind: "postponed", why: "Held.", ...until, ...(model === undefined ? {} : { model }) };
  };
  return {
    look: () => propose(looked.app, looked.project),
    advance: looked.clock.advance,
    models: () => looked.asked().map((request) => request.route.model),
  };
}

describe("a look at a project whose proposer names another route, and both are held", () => {
  const both = { ...proposer, whileHeld: standIn };
  const own = proposer.model;
  const other = standIn.model;
  const held = { opened: [], problems: ["No proposal was made. Held."] };
  const broke = { opened: [], problems: ["No proposal was made. It broke."] };

  it.each([
    ["its own route, when that one returns first", 60_000, 90_000, 60_000, own],
    ["the other route, when that one returns first", 90_000, 60_000, 60_000, other],
    ["its own route, when both return together", 60_000, 60_000, 60_000, own],
  ])("waits, and then asks %s", async (_what, ownMs, otherMs, firstMs, asked) => {
    const round = await roundOf(both, { model: own, forMs: ownMs }, { model: other, forMs: otherMs });
    expect(await round.look()).toEqual(held);
    round.advance(firstMs - 1);
    expect(await round.look()).toEqual(held);
    expect(round.models()).toEqual([own, other]);

    round.advance(1);
    expect(await round.look()).toEqual(opened("improve-one"));
    expect(round.models()).toEqual([own, other, asked]);
  });

  it("asks the route that returned first also when it looks again after both did", async () => {
    const round = await roundOf(both, { model: own, forMs: 90_000 }, { model: other, forMs: 60_000 });
    await round.look();
    round.advance(120_000);
    expect(await round.look()).toEqual(opened("improve-one"));
    expect(round.models()).toEqual([own, other, other]);
  });

  it("takes one run more than a proposer of one route, and never another", async () => {
    const refusals = [own, other, own, other].map((model, index) => ({ model, forMs: (index + 1) * 1_000 }));
    const round = await roundOf(both, ...refusals);
    for (let look = 0; look < 5; look += 1) {
      expect(await round.look()).toEqual(held);
      round.advance(10_000);
    }
    expect(round.models()).toEqual([own, other, own]);
  });

  it("asks the other route once more when its run there failed, at the next look and not at once", async () => {
    const round = await roundOf(both, { model: own, forMs: 60_000 }, "It broke.");
    expect(await round.look()).toEqual(broke);
    expect(round.models()).toEqual([own, other]);
    expect(await round.look()).toEqual(opened("improve-one"));
    expect(round.models()).toEqual([own, other, other]);
  });

  it("waits for no route whose runtime gave no instant: its own is asked again at the next look", async () => {
    const round = await roundOf(both, { model: own }, { model: other });
    expect(await round.look()).toEqual(held);
    expect(round.models()).toEqual([own, other]);
    expect(await round.look()).toEqual(opened("improve-one"));
    expect(round.models()).toEqual([own, other, own]);
  });

  it("goes to another runtime at once when the whole runtime of its own route is held", async () => {
    const elsewhere = { runtime: "elsewhere", model: "a-third" };
    const round = await roundOf({ ...proposer, whileHeld: elsewhere }, { forMs: 60_000 });
    expect(await round.look()).toEqual(opened("improve-one"));
    expect(round.models()).toEqual([own, "a-third"]);
  });

  it("asks its own route again when its run there failed, since a run that failed holds nothing", async () => {
    const round = await roundOf({ ...proposer, whileHeld: { runtime: "elsewhere" } }, "It broke.");
    expect(await round.look()).toEqual(broke);
    expect(await round.look()).toEqual(opened("improve-one"));
    expect(round.models()).toEqual([own, own]);
  });

  it("goes to the other route when its own is refused again after a hold of the whole runtime", async () => {
    const round = await roundOf(both, { forMs: 60_000 }, { model: own, forMs: 90_000 });
    expect(await round.look()).toEqual(held);
    round.advance(60_000);
    expect(await round.look()).toEqual(opened("improve-one"));
    expect(round.models()).toEqual([own, own, other]);
  });
});
