import { describe, expect, it } from "vitest";
import type { GateRequest } from "../../ports.ts";
import { testApplication } from "../../testing/fakes.ts";
import { runRequest } from "../../testing/runtime-contract.ts";
import { Closing, giveUpLongWaitsOnClosing, type IsWaitGivenUp } from "../closing.ts";

const { run: ref, workspace } = runRequest({ path: "memory://stream-1" });
const request: GateRequest = {
  ref,
  workspace,
  repository: "/repositories/shop.git",
  gates: [],
  environment: {},
};

const CALLERS: { readonly caller: string; readonly says?: IsWaitGivenUp; readonly heard: boolean[] }[] = [
  { caller: "that says nothing", heard: [false, true] },
  { caller: "that still waits", says: async () => false, heard: [false, true] },
  { caller: "that gave the wait up", says: async () => true, heard: [true, true] },
];

describe.each(["runRound", "evidenceOfFailedGate"] as const)(
  "%s, asked by a boros that may close",
  (order) => {
    it.each(CALLERS)(
      "hears that the wait is given up from its caller, $caller, and from the closing",
      async ({ says, heard }) => {
        const app = testApplication({});
        const closing = new Closing();
        const told: (boolean | undefined)[] = [];
        const hear = async (_request: GateRequest, isGivenUp?: IsWaitGivenUp) => {
          told.push(await isGivenUp?.());
          closing.beginClosing();
          told.push(await isGivenUp?.());
        };
        Object.assign(app.world, { [order]: hear });
        const { gates } = giveUpLongWaitsOnClosing(app, closing);
        await gates[order](request, says).catch(() => {});
        await Promise.resolve();
        expect(told).toEqual(heard);
      },
    );
  },
);
