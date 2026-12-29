import type { StepFailure } from "@boros/kernel";
import { expect, it } from "vitest";
import { testApplication } from "../../testing/fakes.ts";
import { routeNotNamed, routeThatNeedsTheTrunk } from "../../testing/newer-trunk.ts";
import { changeGreeting, PARTS_OF_SHOP, shopWhoseTrunk } from "../../testing/refused-on-newer-trunk.ts";
import { stream } from "../../testing/requests.ts";
import { isCurrentTrunkNeeded } from "../newer-trunk.ts";

const refusal = { gate: "mutation", detail: "survived" };

it.each<[string, StepFailure | undefined, boolean]>([
  ["the refusal itself", { kind: "change_refused", ...refusal }, true],
  ["a finding that needs it", { kind: "review_rejected", findings: [routeThatNeedsTheTrunk] }, true],
  ["a finding that does not", { kind: "review_rejected", findings: [routeNotNamed] }, false],
  ["a run that gave up since", { kind: "run_failed", why: "It is hard." }, false],
  ["a gate that refused the repair", { kind: "gate_failed", ...refusal }, false],
  ["no failure", undefined, false],
])(
  "after a check at the remote refused a change, a run that answers %s needs the current trunk or not",
  async (_what, feedback, isNeeded) => {
    const app = testApplication({ ...PARTS_OF_SHOP, ...shopWhoseTrunk("stays") });
    await changeGreeting(app);

    const continues = { interrupted: false, ...(feedback === undefined ? {} : { feedback }) };
    expect(await isCurrentTrunkNeeded(app, stream, continues)).toBe(isNeeded);
  },
);
