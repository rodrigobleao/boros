import type { Card, Settings } from "@boros/shared";
import type { z } from "zod";
import type { CheckState } from "../core/backend";
import type { Db } from "../db/database";
import type { DigestService } from "../digest/digest";
import type { UsageTracker } from "../feast/usage";
import type { InterviewQueue } from "../interviews/queue";
import type { Notifier } from "../notifications/notifier";
import type { BorosPaths } from "../paths";
import type { LoadSignals } from "../scheduler/parallel";
import type { SessionManager } from "../sessions/manager";
import type { Updater } from "../update/updater";

/**
 * A read-only inspection tool, as runtimes receive it (ADR 0049): any runtime adapter can expose it to its model.
 * The handler validates its input, never writes anything, and returns text already masked and paged.
 */
export interface InspectorTool {
  name: string;
  description: string;
  /** The tool's input; every tool also takes an optional `cursor` for the next page of a long answer. */
  input: z.ZodObject<z.ZodRawShape>;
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
  updater: Pick<Updater, "isPending" | "holding" | "drain">;
  settings: () => Settings;
  /**
   * The machine's load as the scheduler reads it; absent, the tools read the operating system's own figures. The
   * parallelism limit they report is decided from these (decideParallelism).
   */
  signals?: () => LoadSignals;
  /** CI on a branch, as the merge reads it; absent, the merge queue says the state is not readable here. */
  checks?: (project: string, card: Card, branch: string) => Promise<CheckState>;
  paths: BorosPaths;
  now: () => Date;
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
