import type { CommitId, Place } from "@boros/kernel";
import type { TrunkJudgement } from "../gates/remote-checks.ts";
import { FakeChecks } from "./checks.ts";
import type { FakeWorld } from "./world.ts";

export type TrunkAnswer = TrunkJudgement | Error;

export function checksWithTrunkAnswers(world: FakeWorld, trunk: readonly TrunkAnswer[]): FakeChecks {
  const checks = new FakeChecks();
  let readings = 0;
  let earlierRun: Place | undefined;
  checks.earlierRunOfTrunk = (commit) => (commit === world.trunk ? earlierRun : undefined);
  checks.onChecks = (commit: CommitId) => {
    if (commit !== world.trunk) return { kind: "passed" };
    const said = trunk[Math.min(readings, trunk.length - 1)];
    readings += 1;
    if (said instanceof Error) throw said;
    if (said?.kind === "failed") return said;
    earlierRun = said?.standsOn;
    return { kind: "passed" };
  };
  return checks;
}
