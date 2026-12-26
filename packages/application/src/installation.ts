import { type CommitId, CommitIdSchema, type Instant, InstantSchema } from "@boros/kernel";
import { z } from "zod";
import type { Application, Awaitable } from "./ports.ts";

export const MAX_UPDATE_OUTPUT_CHARS = 2_000;

const UPDATE_STAGES = ["take", "install", "doctor"] as const;

const StartOfBorosSchema = z
  .object({
    kind: z.literal("started"),
    version: z.string().min(1),
    commit: CommitIdSchema.optional(),
    at: InstantSchema,
  })
  .readonly();
export type StartOfBoros = z.infer<typeof StartOfBorosSchema>;

const RefusedUpdateSchema = z
  .object({
    kind: z.literal("updateRefused"),
    running: CommitIdSchema,
    tried: CommitIdSchema,
    stage: z.enum(UPDATE_STAGES),
    said: z.string().max(MAX_UPDATE_OUTPUT_CHARS),
    at: InstantSchema,
  })
  .readonly();
export type RefusedUpdate = z.infer<typeof RefusedUpdateSchema>;

export const InstallationRecordSchema = z.discriminatedUnion("kind", [
  StartOfBorosSchema,
  RefusedUpdateSchema,
]);
export type InstallationRecord = z.infer<typeof InstallationRecordSchema>;

export type RefusalOfUpdateRead = "none" | "readable" | "unreadable";

export interface InstallationRecordKeeper {
  recordInstallation(record: InstallationRecord): Awaitable<void>;
  installationRecords(): Awaitable<InstallationRecord[]>;
  refusalOfUpdateTo(tried: CommitId): Awaitable<RefusalOfUpdateRead>;
}

export const InstallationSummarySchema = z.object({
  running: StartOfBorosSchema.optional(),
  starts: z.array(StartOfBorosSchema),
  refusedUpdates: z.array(RefusedUpdateSchema),
});
export type InstallationSummary = z.infer<typeof InstallationSummarySchema>;

export const NO_INSTALLATION_RECORDS: readonly InstallationRecord[] = [];
export const EMPTY_INSTALLATION_SUMMARY: InstallationSummary = { starts: [], refusedUpdates: [] };

export function summarizeInstallation(
  records: readonly InstallationRecord[],
  since: Instant,
  until: Instant,
): InstallationSummary {
  const untilThen = records.filter(({ at }) => at <= until);
  const running = untilThen.findLast((record) => record.kind === "started");
  const inWindow = untilThen.filter(({ at }) => at >= since).sort((one, other) => one.at - other.at);
  return {
    ...(running === undefined ? {} : { running }),
    starts: inWindow.filter((record) => record.kind === "started"),
    refusedUpdates: inWindow.filter((record) => record.kind === "updateRefused"),
  };
}

function keepLastLinesOfOutput(printed: string): string {
  const text = printed.trim();
  if (text.length <= MAX_UPDATE_OUTPUT_CHARS) return text;
  const endAndOneBefore = text.slice(-(MAX_UPDATE_OUTPUT_CHARS + 1));
  return endAndOneBefore.slice(endAndOneBefore.indexOf("\n") + 1).slice(-MAX_UPDATE_OUTPUT_CHARS);
}

export function recordStartOfBoros(
  app: Pick<Application, "store">,
  start: Omit<StartOfBoros, "kind">,
): Promise<void> {
  return app.store.transaction((tx) => tx.recordInstallation({ kind: "started", ...start }));
}

export function recordRefusedUpdate(
  app: Pick<Application, "store">,
  { printed, ...update }: Omit<RefusedUpdate, "kind" | "said"> & { readonly printed: string },
): Promise<void> {
  const said = keepLastLinesOfOutput(printed);
  return app.store.transaction((tx) => tx.recordInstallation({ kind: "updateRefused", ...update, said }));
}
