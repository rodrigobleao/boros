import { InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { PendingEffect } from "../../ports.ts";
import { runUntilIdle } from "../../service/run.ts";
import { oneStep, plan } from "../../testing/requests.ts";
import { pendingOf } from "../../testing/sessions-at-work.ts";
import { appWithPlaces, second } from "../../testing/urgent-places.ts";
import { findStreamsWaitingForNextTry } from "../effects-due.ts";

const NOW = InstantSchema.parse(5);
const LATER = InstantSchema.parse(6);

async function roundOfGates(): Promise<PendingEffect> {
  const { app } = appWithPlaces(1);
  app.world.onGates = () => {
    throw new Error("The machine is busy.");
  };
  await plan(app, second, oneStep);
  await runUntilIdle(app);
  const [round] = await pendingOf(app);
  if (round?.effect.kind !== "RunGates") throw new Error("No round of gates waits.");
  return round;
}

describe("the streams whose work here waits for its next try", () => {
  it("are those with no work that is due, whatever their wait for the remote", async () => {
    const round = await roundOfGates();
    const waits = { ...round, retryAt: LATER };
    const due = { ...round, retryAt: NOW };
    const remote: PendingEffect = {
      ...due,
      effect: { kind: "AwaitChecks", ask: 1, purpose: "step" },
    };
    expect(findStreamsWaitingForNextTry([waits], NOW)).toEqual(new Set([second]));
    expect(findStreamsWaitingForNextTry([due], NOW)).toEqual(new Set());
    expect(findStreamsWaitingForNextTry([waits, due], NOW)).toEqual(new Set());
    expect(findStreamsWaitingForNextTry([waits, remote], NOW)).toEqual(new Set([second]));
    expect(findStreamsWaitingForNextTry([{ ...remote, retryAt: LATER }], NOW)).toEqual(new Set());
  });
});
