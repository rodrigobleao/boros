import type { Policy } from "@boros/kernel";
import type { Inbox } from "../inbox.ts";
import type {
  AgentRuntime,
  Application,
  Clock,
  CodeMap,
  GateRunner,
  IdSource,
  WorkStore,
  Workspaces,
} from "../ports.ts";
import type { ProjectConfig } from "../project.ts";
import type { RemoteChecks } from "../remote-checks.ts";
import { IsolationSchema } from "../run-contract.ts";
import type { Troubles } from "../troubles.ts";
import { FakeChecks } from "./checks.ts";
import { sequentialIds, tickingClock } from "./clocks.ts";
import { FakeInbox } from "./inbox.ts";
import { MemoryStore } from "./memory-store.ts";
import { directoryOf, TEST_POLICY, TEST_PROJECT } from "./projects.ts";
import { RecordedTroubles } from "./troubles.ts";
import { FakeWorld } from "./world.ts";

export type TestApplication = Application & { readonly store: WorkStore; readonly world: FakeWorld };

/** An application over a store and a fake world, with a repeatable clock and repeatable ids. */
export function testApplication(parts: {
  store?: WorkStore;
  world?: FakeWorld;
  policy?: Policy;
  ids?: IdSource;
  clock?: Clock;
  project?: ProjectConfig;
  ports?: AgentRuntime & Workspaces & GateRunner & CodeMap;
  inbox?: Inbox;
  checks?: RemoteChecks;
  troubles?: Troubles;
}): TestApplication {
  const world = parts.world ?? new FakeWorld();
  const ports = parts.ports ?? world;
  return {
    store: parts.store ?? new MemoryStore(),
    clock: parts.clock ?? tickingClock(),
    ids: parts.ids ?? sequentialIds(),
    policy: parts.policy ?? TEST_POLICY,
    projects: directoryOf(parts.project ?? TEST_PROJECT),
    runtime: ports,
    workspaces: ports,
    gates: ports,
    underWay: world,
    notifier: world,
    codeMap: ports,
    inbox: parts.inbox ?? new FakeInbox(),
    checks: parts.checks ?? new FakeChecks(),
    troubles: parts.troubles ?? new RecordedTroubles(),
    skills: {
      plan: "Use as few steps as the work has.",
      implement: "Leave your changes uncommitted.",
      review: "Leave style to the linter.",
    },
    isolation: IsolationSchema.parse({}),
    world,
  };
}

export type { FakeEnding } from "./endings.ts";
export { directoryOf, TEST_POLICY, TEST_PROJECT } from "./projects.ts";
export { FakeWorld } from "./world.ts";
