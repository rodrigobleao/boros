import { PolicySchema } from "@boros/kernel";
import { PROJECT_CHECKED_ONCE_WHOLE } from "./checked-projects.ts";
import { FakeChecks } from "./checks.ts";
import { FakeWorld } from "./fakes.ts";
import { requestsAtLadderEnd } from "./ladder-end.ts";
import { MemoryStore } from "./memory-store.ts";
import { TEST_POLICY, TEST_PROJECT } from "./projects.ts";

export const CLASHING_FILE = "src/prices.ts";
export const REFUSED_LINE = "src/books.ts:12";

const ONE_TRY = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });

function projectOf(world: FakeWorld, checks: FakeChecks, project = TEST_PROJECT) {
  return { store: new MemoryStore(), world, checks, project, policy: ONE_TRY };
}

export function createProjectWhoseTrunkClashes(answer: () => unknown) {
  const world = new FakeWorld();
  world.onAnalyze = answer;
  world.onIntegrate = () =>
    requestsAtLadderEnd(world).length > 0
      ? undefined
      : { kind: "conflict", clashing: { count: 1, paths: [CLASHING_FILE] } };
  return projectOf(world, new FakeChecks());
}

export function createProjectWhoseChecksRefuse(answer: () => unknown) {
  const world = new FakeWorld();
  const checks = new FakeChecks();
  world.onAnalyze = answer;
  checks.onChecks = () =>
    requestsAtLadderEnd(world).length > 0
      ? { kind: "passed" }
      : { kind: "failed", gate: "mutation", detail: `survived: ${REFUSED_LINE}`, certain: true };
  return projectOf(world, checks, PROJECT_CHECKED_ONCE_WHOLE);
}
