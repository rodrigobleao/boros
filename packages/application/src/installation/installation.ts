import { type CommitId, CommitIdSchema, type Instant, InstantSchema } from "@boros/kernel";
import { z } from "zod";
import type { Application, Awaitable } from "../ports.ts";
import { replaceLinesThatHoldKeys } from "../shared/lines-that-hold-keys.ts";
import { ServiceChangeByHandSchema, StopByHandSchema } from "./acts-by-hand.ts";

export const MAX_UPDATE_OUTPUT_CHARS = 2_000;

const UPDATE_STAGES = ["take", "install", "doctor", "rehearsal", "putBack", "trial"] as const;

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

const MoveOfRuntimeSchema = z
  .object({
    kind: z.literal("runtimeMoved"),
    left: CommitIdSchema,
    taken: CommitIdSchema,
    at: InstantSchema,
  })
  .readonly();
export type MoveOfRuntime = z.infer<typeof MoveOfRuntimeSchema>;

export type PrintedByUpdate = { readonly printed: string; readonly kept: "start" | "end" };

export const InstallationRecordSchema = z.discriminatedUnion("kind", [
  StartOfBorosSchema,
  RefusedUpdateSchema,
  MoveOfRuntimeSchema,
  StopByHandSchema,
  ServiceChangeByHandSchema,
]);
export type InstallationRecord = z.infer<typeof InstallationRecordSchema>;

export type RefusalOfUpdateRead =
  | { readonly kind: "none" }
  | { readonly kind: "readable"; readonly update: RefusedUpdate }
  | { readonly kind: "unreadable" };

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

function keepStartOfOutput(printed: string): string {
  return printed.trim().slice(0, MAX_UPDATE_OUTPUT_CHARS);
}

const CUT_OF_EACH_KEPT_PART = {
  start: keepStartOfOutput,
  end: keepLastLinesOfOutput,
} as const satisfies Readonly<Record<PrintedByUpdate["kept"], (printed: string) => string>>;

export function recordStartOfBoros(
  app: Pick<Application, "store">,
  start: Omit<StartOfBoros, "kind">,
): Promise<void> {
  return app.store.transaction((tx) => tx.recordInstallation({ kind: "started", ...start }));
}

export type RefusalToKeep = Omit<RefusedUpdate, "kind" | "said"> & PrintedByUpdate;

export function composeRefusedUpdate({ printed, kept, ...update }: RefusalToKeep): RefusedUpdate {
  const said = CUT_OF_EACH_KEPT_PART[kept](replaceLinesThatHoldKeys(printed));
  return { kind: "updateRefused", ...update, said };
}

export async function recordRefusedUpdate(
  app: Pick<Application, "store">,
  refusal: RefusalToKeep,
): Promise<RefusedUpdate> {
  const refused = composeRefusedUpdate(refusal);
  await app.store.transaction((tx) => tx.recordInstallation(refused));
  return refused;
}

export function recordMoveOfRuntime(
  app: Pick<Application, "store">,
  move: Omit<MoveOfRuntime, "kind">,
): Promise<void> {
  return app.store.transaction((tx) => tx.recordInstallation({ kind: "runtimeMoved", ...move }));
}
