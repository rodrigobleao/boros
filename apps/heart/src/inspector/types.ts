import type { Card, Settings } from "@boros/shared";
import type { z } from "zod";
import type { CheckState } from "../core/backend";
import type { Db } from "../db/database";
import type { DigestService } from "../digest/digest";
import type { UsageTracker } from "../feast/usage";
import type { FailedJob } from "../github/ci-log";
import type { InterviewQueue } from "../interviews/queue";
import type { Footprint } from "../janitor/footprint";
import type { Notifier } from "../notifications/notifier";
import type { BorosPaths } from "../paths";
import type { LoadSignals } from "../scheduler/parallel";
import type { QueuePicture } from "../scheduler/queue-holders";
import type { SchedulingInput } from "../scheduler/select";
import type { Build } from "../server/health";
import type { SessionManager } from "../sessions/manager";
import type { Updater } from "../update/updater";
import type { MachineProbe } from "./probe";

/**
 * A read-only inspection tool, as runtimes receive it (ADR 0049): any runtime adapter can expose it to its model.
 * The handler validates its input, never writes anything, and returns text already masked and paged.
 */
export interface InspectorTool {
  name: string;
  description: string;
  /** The tool's input; every tool also takes an optional `cursor` for the next page of a long answer. */
  input: z.ZodObject<z.ZodRawShape>;
  /** False for an action tool (ADR 0077): it changes what boros does; inspector tools never set it and only read. */
  readOnly?: false;
  handler(input: unknown): Promise<string>;
}

/** Reads of the heart's database only: the inspector is given no way to write it. */
export type ReadDb = Pick<Db, "get" | "all" | "kvGet">;

/** A card as the cache holds it, with when the cache last changed it. */
export interface CachedCard {
  card: Card;
  updatedAt: string;
}

/** The heart's local card cache (HEART-54), read without reaching GitHub. */
export interface CardReader {
  /** The project's cards; every project's for null. */
  list(project: string | null): CachedCard[];
}

/**
 * What inspector tools may read. `project` is the session's project: a project's session sees that project only,
 * a global session (project null) sees every project. Services are narrowed to their reads.
 */
export interface InspectorContext {
  project: string | null;
  db: ReadDb;
  cards: CardReader;
  sessions: Pick<SessionManager, "get" | "list" | "messages" | "route" | "isLive">;
  notifier: Pick<Notifier, "unread">;
  digest: Pick<DigestService, "item" | "mergedBetween">;
  interviews: Pick<InterviewQueue, "projects" | "view" | "waitingCount" | "pausedByQuota" | "gaveUp">;
  usage: Pick<UsageTracker, "get" | "all" | "currentSessionPct" | "rateLimitedRecently">;
  updater: Pick<Updater, "isPending" | "holding" | "drain" | "batch" | "urgency" | "onRelease">;
  settings: () => Settings;
  scheduling: SchedulingView;
  /** CI on a branch, as the merge reads it; absent, the merge queue says the state is not readable here. */
  checks?: (project: string, card: Card, branch: string) => Promise<CheckState>;
  /** The failed CI jobs of a card's branch or of a repository's default branch, with raw logs; absent: none readable. */
  ciJobs?: (project: string, target: CiTarget) => Promise<FailedJob[]>;
  paths: BorosPaths;
  now: () => Date;
  /** What the heart runs: the version and commit it booted from, read once at boot. */
  build: () => Promise<Build>;
  /** boros's disk footprint as the janitor's last sweep measured it, or null before the first sweep. */
  footprint: () => Footprint | null;
  /** The machine outside the heart's state (disk, git, log files); absent, the real one. */
  machine?: MachineProbe;
}

/** Whose CI to read: a card's branch (its pull request's), or a repository's default branch. */
export type CiTarget =
  | { kind: "branch"; card: Card; branch: string }
  | { kind: "default"; repo: string | null };

/** The scheduler as the heart's own tick sees it, so the tools never keep a copy of what the heart decides. */
export interface SchedulingView {
  /** What the scheduler plans one project's cards from. */
  input(cards: Card[]): SchedulingInput;
  /** What the parallelism limit is decided from: running cards, interrupted ones to resume, the machine's load. */
  load(): { active: number; resuming: number; signals: LoadSignals };
  /** Whether the project's eat state, or self-consumption, lets this card start now. */
  allows(project: string, card: Card): boolean;
  /** Why the heart holds the card for a reason the scheduler's functions do not know, or null. */
  hold(project: string, card: Card): string | null;
  /** The project's slots against scheduler.maxAgents and the files holding its queue, from planBatch (HEART-161). */
  queue?(project: string, cards: Card[]): QueuePicture;
}

/** One tool of a group, before the registry adds paging, masking and input validation. */
export interface InspectorToolDef<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  description: string;
  input: S;
  run(ctx: InspectorContext, input: z.infer<z.ZodObject<S>>): string | Promise<string>;
}

/** Keeps a definition's input type tied to its schema. */
export function defineTool<S extends z.ZodRawShape>(def: InspectorToolDef<S>): InspectorToolDef<S> {
  return def;
}
