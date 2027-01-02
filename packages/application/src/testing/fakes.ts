import type { Policy, StartConditions } from "@boros/kernel";
import { IsolationSchema, type KnownPlacesOfRun, NO_PLACE_KNOWN } from "../agent/run-contract.ts";
import type { RemoteChecks } from "../gates/remote-checks.ts";
import type { Examinable } from "../installation/checkup.ts";
import type { CodeOfBoros } from "../installation/code-of-boros.ts";
import type { Disk } from "../installation/disk.ts";
import type { VitalSigns } from "../installation/vital-signs.ts";
import type { TroublesOfBoros } from "../log/troubles.ts";
import type { ChangeRecords } from "../merge/change-record.ts";
import type { Application, Clock, IdSource, WorkStore } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { Quotas } from "../reports/quota.ts";
import type { Inbox } from "../service/inbox.ts";
import type { OpenIssues } from "../service/open-issues.ts";
import { FakeChecks } from "./checks.ts";
import { sequentialIds, tickingClock } from "./clocks.ts";
import { FakeCodeOfBoros } from "./code-of-boros.ts";
import { FakeDisk } from "./disk.ts";
import { FakeInbox } from "./inbox.ts";
import { MemoryStore } from "./memory-store.ts";
import { FakeOpenIssues } from "./open-issues.ts";
import { directoryOf, TEST_POLICY, TEST_PROJECT } from "./projects.ts";
import { FakeRecords } from "./records.ts";
import { FakeRehearsalTurns } from "./rehearsal-turns.ts";
import { RecordedTroubles } from "./troubles.ts";
import { FakeVitalSigns } from "./vital-signs.ts";
import { FakeWorld } from "./world.ts";

export type TestApplication = Application & {
  readonly store: WorkStore;
  readonly world: FakeWorld;
  /** The parts that look at themselves. There is none until a test adds one. */
  readonly parts: Examinable[];
  readonly rehearsalTurns: FakeRehearsalTurns;
};

type PlacesOutside = Pick<Application, "inbox" | "openIssues" | "checks" | "records">;

function fakePlacesOutside(given: Partial<PlacesOutside>): PlacesOutside {
  return {
    inbox: given.inbox ?? new FakeInbox(),
    openIssues: given.openIssues ?? new FakeOpenIssues(),
    checks: given.checks ?? new FakeChecks(),
    records: given.records ?? new FakeRecords(),
  };
}

/** An application over a store and a fake world, with a repeatable clock and repeatable ids. */
export function testApplication(parts: {
  store?: WorkStore;
  world?: FakeWorld;
  policy?: Policy;
  startConditions?: StartConditions;
  ids?: IdSource;
  clock?: Clock;
  project?: ProjectConfig;
  inbox?: Inbox;
  openIssues?: OpenIssues;
  checks?: RemoteChecks;
  records?: ChangeRecords;
  troubles?: TroublesOfBoros;
  quotas?: Quotas;
  disk?: Disk;
  vitalSigns?: VitalSigns;
  rehearsalTurns?: FakeRehearsalTurns;
  codeOfBoros?: CodeOfBoros;
  knownPlaces?: KnownPlacesOfRun;
}): TestApplication {
  const world = parts.world ?? new FakeWorld();
  return {
    store: parts.store ?? new MemoryStore(),
    clock: parts.clock ?? tickingClock(),
    ids: parts.ids ?? sequentialIds(),
    policy: parts.policy ?? TEST_POLICY,
    ...(parts.startConditions === undefined ? {} : { startConditions: parts.startConditions }),
    projects: directoryOf(parts.project ?? TEST_PROJECT),
    runtime: world,
    workspaces: world,
    codeOfBoros: parts.codeOfBoros ?? new FakeCodeOfBoros(),
    gates: world,
    rehearsalTurns: parts.rehearsalTurns ?? new FakeRehearsalTurns(),
    underWay: world,
    notifier: world,
    codeMap: world,
    ...fakePlacesOutside(parts),
    troubles: parts.troubles ?? new RecordedTroubles(),
    // The runtime of these tests has no quota that anything reads, unless a test hands one in.
    quotas: parts.quotas ?? { read: async () => undefined },
    // Far more room than any floor, unless a test hands in a disk that it fills.
    disk: parts.disk ?? new FakeDisk(),
    vitalSigns: parts.vitalSigns ?? new FakeVitalSigns(),
    skills: {
      plan: "Use as few steps as the work has.",
      implement: "Leave your changes uncommitted.",
      review: "Leave style to the linter.",
      propose: "Propose the smallest change.",
      diagnose: "Say the cause, and show it.",
      interview: "Answer with how it would be.",
      issues: "Take each issue apart.",
    },
    isolation: IsolationSchema.parse({}),
    writtenIsolation: { isolation: IsolationSchema.parse({}), isolationToCome: IsolationSchema.parse({}) },
    knownPlaces: parts.knownPlaces ?? NO_PLACE_KNOWN,
    parts: [],
    world,
  };
}

export type { FakeEnding } from "./endings.ts";
export { directoryOf, NO_REPLAN_POLICY, TEST_POLICY, TEST_PROJECT } from "./projects.ts";
export { FakeWorld } from "./world.ts";
