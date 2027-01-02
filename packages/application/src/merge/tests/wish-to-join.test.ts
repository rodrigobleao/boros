import type { CommitId, IntegrationOutcome, StreamId } from "@boros/kernel";
import { describe, expectTypeOf, it } from "vitest";
import type { Workspaces } from "../../ports.ts";
import type { ProjectConfig } from "../../project/project.ts";
import type { PutOnTrunkOutcome, WorkJoinedOnTrunk } from "../way-onto-trunk.ts";

const WISH = { answer: { kind: "joined" }, maxCharsOfPlaces: 1 } as const;

type Order = readonly [ProjectConfig, StreamId, CommitId];

describe("the answer of an order to put a stream on the trunk", () => {
  it("is never a joining when the order does not ask for it", () => {
    const putOnTop = (workspaces: Workspaces, order: Order) => workspaces.putOnTopOfTrunk(...order);
    const integrate = (workspaces: Workspaces, order: Order) => workspaces.integrate(...order);
    expectTypeOf(putOnTop).returns.resolves.toEqualTypeOf<PutOnTrunkOutcome>();
    expectTypeOf(integrate).returns.resolves.toEqualTypeOf<IntegrationOutcome>();
  });

  it("may be a joining when the order asks for it", () => {
    const putOnTop = (workspaces: Workspaces, order: Order) => workspaces.putOnTopOfTrunk(...order, WISH);
    const integrate = (workspaces: Workspaces, order: Order) =>
      workspaces.integrate(...order, undefined, WISH);
    type Joined = { readonly kind: "joined" } & WorkJoinedOnTrunk;
    expectTypeOf<Joined>().toExtend<Awaited<ReturnType<typeof putOnTop>>>();
    expectTypeOf<Joined>().toExtend<Awaited<ReturnType<typeof integrate>>>();
  });
});
