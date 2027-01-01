import {
  type CommitId,
  type Effect,
  MAX_REMOTE_REFUSAL_DETAIL_CHARS,
  PlaceSchema,
  type TrunkOutcome,
} from "@boros/kernel";
import { z } from "zod";
import { WaitGivenUp } from "../agent/closing.ts";
import type { GiveUpIfPaused } from "../agent/waits-under-pause.ts";
import { handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import { saidBy } from "../log/troubles.ts";
import type { Application, PendingEffect, StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { keepBeginningOfFailure } from "../shared/lines-that-hold-keys.ts";
import { cutDetailToReportLength } from "./carry-out-gates.ts";
import { ForgeGaveNoAnswer } from "./remote-checks.ts";

export const TrunkAfterSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("green"), standsOn: PlaceSchema.optional() }),
  z.object({ kind: z.literal("red"), gate: z.string(), detail: z.string() }),
  z.object({ kind: z.literal("unread") }),
]);
type TrunkAfter = z.infer<typeof TrunkAfterSchema>;

export const TRUNK_NOT_READ = { kind: "unread" } as const;

async function judgeTrunkAtCommit(
  app: Application,
  project: ProjectConfig,
  commit: CommitId,
): Promise<TrunkOutcome> {
  try {
    const judged = await app.checks.judgeTrunk(project, commit);
    // why: a refusal longer than the log holds would never be recorded; held by "is red when a check printed more than the log holds, with its first line and the end of what it printed"
    const outcome = cutDetailToReportLength(judged, MAX_REMOTE_REFUSAL_DETAIL_CHARS);
    if (outcome.kind === "passed") return outcome;
    return { kind: "refused", gate: outcome.gate, detail: outcome.detail };
  } catch (error) {
    if (error instanceof WaitGivenUp || error instanceof ForgeGaveNoAnswer) throw error;
    return { kind: "unread", why: keepBeginningOfFailure(saidBy(error)) };
  }
}

export async function readTrunkAfterEntry(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: Extract<Effect, { kind: "ReadTrunk" }>,
  giveUpIfPaused: GiveUpIfPaused,
): Promise<undefined> {
  if (!project.checks) return undefined;
  const outcome = await judgeTrunkAtCommit(app, project, effect.commit);
  const meta = systemCommandMeta(app, pending.origin);
  const { commit, reading } = effect;
  await app.store.transaction(async (tx) => {
    await giveUpIfPaused(tx);
    await handleCommand(app, tx, meta, pending.stream, { type: "ReportTrunk", commit, reading, outcome });
  });
  return undefined;
}

export function findTrunkReadAfterEntry(history: readonly StoredEvent[]): TrunkAfter {
  const read = history.findLast(
    ({ body }) => body.type === "TrunkPassed" || body.type === "TrunkFailed",
  )?.body;
  if (read?.type === "TrunkFailed") return { kind: "red", gate: read.gate, detail: read.detail };
  if (read?.type !== "TrunkPassed") return TRUNK_NOT_READ;
  return { kind: "green", ...(read.standsOn === undefined ? {} : { standsOn: read.standsOn }) };
}
