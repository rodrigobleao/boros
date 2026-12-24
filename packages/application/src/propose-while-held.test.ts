import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { propose } from "./propose.ts";
import { NO_REPLAN_POLICY } from "./testing/fakes.ts";
import { measured, opened, PARKED, proposal, START_MS } from "./testing/proposing.ts";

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
