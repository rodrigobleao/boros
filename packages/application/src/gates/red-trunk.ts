import {
  CommitIdSchema,
  GateNameSchema,
  InstantSchema,
  ProjectIdSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import type { OpenTrouble } from "../log/open-troubles.ts";
import { subjectThatMayWorkAgain } from "../log/troubles.ts";
import { type CheckOnTrunk, isRedCheck, type ToldOfTrunk } from "../merge/check-on-trunk.ts";
import type { Application, PendingEffect, WorkTransaction } from "../ports.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";
import { oneLine, splitIntoVisibleLines, writeInstantAsDate } from "../shared/text.ts";

export const RedTrunkSchema = z.object({
  project: ProjectIdSchema,
  commit: CommitIdSchema,
  gate: GateNameSchema,
  since: InstantSchema,
  streams: z.array(StreamIdSchema),
  detail: z.string(),
});
export type RedTrunk = z.infer<typeof RedTrunkSchema>;

export const MAX_REPORT_SHOWN_CHARS = 300;
const MARK_OF_CUT_REPORT = "[cut] ";

type Telling = { readonly words: string; readonly told?: ToldOfTrunk };

function readRedTrunk(check: CheckOnTrunk, pending: readonly PendingEffect[]): RedTrunk | undefined {
  const streams = pending.filter(({ id }) => check.waiting.includes(id)).map(({ stream }) => stream);
  if (!isRedCheck(check) || streams.length === 0) return undefined;
  const { project, trunk: commit, gate, foundAt: since, printed: detail } = check;
  return { project, commit, gate, since, streams, detail };
}

export function listRedTrunksOf(
  { store }: Pick<Application, "store">,
  project: ProjectConfig,
): Promise<RedTrunk[]> {
  return store.transaction(async (tx) => {
    const pending = await tx.pendingEffects();
    const checks = await tx.checksOnTrunkOf(originOfProject(project));
    return checks.flatMap((check) => readRedTrunk(check, pending) ?? []);
  });
}

function showOnOneLine(printed: string): string {
  return splitIntoVisibleLines(printed).join(" ");
}

function keepEndOfReport(detail: string): string {
  const report = showOnOneLine(detail);
  if (report.length <= MAX_REPORT_SHOWN_CHARS) return report;
  return `${MARK_OF_CUT_REPORT}${report.slice(MARK_OF_CUT_REPORT.length - MAX_REPORT_SHOWN_CHARS)}`;
}

function describeReport(opening: string, detail: string): string {
  const report = keepEndOfReport(detail);
  return report === "" ? `${opening} nothing.` : `${opening}: ${report}`;
}

function describeRedTrunkWith(
  { project, commit, gate, since }: RedTrunk,
  { waiting, report }: { readonly waiting: string; readonly report: string },
): string {
  return oneLine(`
    The trunk of the project ${project} is red at ${commit} for the check ${showOnOneLine(gate)},
    which has refused it without the change of any stream since ${writeInstantAsDate(since)}.
    ${waiting}
    They go on by themselves once it moves or the check passes there,
    and a request that mends it is judged as usual.
    ${report}
  `);
}

export function describeRedTrunkToOwner(red: RedTrunk): string {
  return describeRedTrunkWith(red, {
    waiting: `Streams that wait for it: ${red.streams.length}.`,
    report: describeReport("The check reported", red.detail),
  });
}

export function describeRedTrunkAsFirstTold(red: RedTrunk, { streams, detail }: ToldOfTrunk): string {
  return describeRedTrunkWith(red, {
    waiting: `Streams that waited for it when this was first told: ${streams.length}, and \`boros status\` says how many wait now.`,
    report: describeReport("By then the check had reported", detail),
  });
}

export function describeWaitForRedTrunk({ gate }: RedTrunk): string {
  return `waiting for the trunk, which the check ${showOnOneLine(gate)} refuses by itself`;
}

function describeWhatEndedWait({ kind, returned }: CheckOnTrunk): string {
  if (kind === "passed") return "the check passes there now, and the streams that waited are judged again";
  if (returned.length > 0)
    return "the trunk moved, and the streams that waited are judged again on top of it";
  return "no stream waits for it any more";
}

function describeEndOfRedTrunk(check: CheckOnTrunk): string {
  const { project, trunk, gate } = check;
  return `The wait for the trunk of the project ${project}, red at ${trunk} for the check ${showOnOneLine(gate)}, is over: ${describeWhatEndedWait(check)}.`;
}

function nameTroubleOfRedTrunk({ project, gate }: Pick<CheckOnTrunk, "project" | "gate">): string {
  return `the check ${gate} that refuses the trunk of the project ${project}`;
}

export function leaveOutTroublesOfRedTrunks(
  troubles: readonly OpenTrouble[],
  redTrunks: readonly RedTrunk[],
): OpenTrouble[] {
  const subjectsOfRedTrunks = new Set(redTrunks.map(nameTroubleOfRedTrunk));
  return troubles.filter(({ about }) => !subjectsOfRedTrunks.has(about));
}

function chooseWhatToTell(check: CheckOnTrunk, pending: readonly PendingEffect[]): Telling | undefined {
  const { told } = check;
  const red = readRedTrunk(check, pending);
  if (red) {
    const { streams, detail } = red;
    // why: a stream more that waits, or a check that prints its time, would make other words, which are told again; held by "is told once, however many streams come to wait for it and whatever the check prints when it is asked again"
    const asTold = told ?? { streams, detail };
    return { words: describeRedTrunkAsFirstTold(red, asTold), told: asTold };
  }
  return told && { words: describeEndOfRedTrunk(check) };
}

async function tellRedTrunksOf(
  { troubles }: Pick<Application, "troubles">,
  tx: Pick<WorkTransaction, "checksOnTrunkOf" | "keepCheckOnTrunk">,
  project: ProjectConfig,
  pending: readonly PendingEffect[],
): Promise<void> {
  const checks = await tx.checksOnTrunkOf(originOfProject(project));
  const wordsOfGates = new Map<CheckOnTrunk["gate"], string[]>();
  for (const check of checks) {
    const telling = chooseWhatToTell(check, pending);
    const words = telling === undefined ? [] : [telling.words];
    wordsOfGates.set(check.gate, [...(wordsOfGates.get(check.gate) ?? []), ...words]);
    if (telling && telling.told !== check.told) await tx.keepCheckOnTrunk({ ...check, told: telling.told });
  }
  for (const [gate, words] of wordsOfGates)
    troubles.tell(subjectThatMayWorkAgain(nameTroubleOfRedTrunk({ project: project.id, gate })), words);
}

export async function tellRedTrunks(
  app: Pick<Application, "projects" | "troubles">,
  tx: Pick<WorkTransaction, "checksOnTrunkOf" | "keepCheckOnTrunk">,
  pending: readonly PendingEffect[],
): Promise<void> {
  for (const project of app.projects.all()) await tellRedTrunksOf(app, tx, project, pending);
}
