import { saidBy } from "@boros/application";
import type { CommitId } from "@boros/kernel";
import { readUnprovenVersion, type UnprovenVersion } from "./unproven-version.ts";
import { readTrialOfUpdate, type TrialOfUpdate, type TrialRead } from "./update-trial.ts";

export type StandingOfVersion =
  | { readonly kind: "nothingAgainstIt" }
  | { readonly kind: "onTrial"; readonly trial: TrialOfUpdate }
  | { readonly kind: "unprovenAndStays"; readonly unproven: UnprovenVersion }
  | { readonly kind: "cannotBeTold"; readonly why: string };

type TrialOrWhyUnread =
  Exclude<TrialRead, { kind: "unreadable" }> | { readonly kind: "unreadable"; readonly why: string };

export function readTrialOrWhyUnread(dataDir: string): TrialOrWhyUnread {
  try {
    const read = readTrialOfUpdate(dataDir);
    if (read.kind !== "unreadable") return read;
    return { kind: "unreadable", why: "The file of the trial of an update does not read as one." };
  } catch (failure) {
    return {
      kind: "unreadable",
      why: `The file of the trial of an update cannot be read: ${saidBy(failure)}`,
    };
  }
}

export function findStandingOfVersion(running: CommitId | undefined, dataDir: string): StandingOfVersion {
  if (running === undefined)
    return { kind: "cannotBeTold", why: "It is not known which commit of boros runs." };
  // why: a judge writes the mark and then closes the trial, so the mark read first could miss both; held by "sees the mark when the judge writes it and closes the trial between the two reads"
  const trialRead = readTrialOrWhyUnread(dataDir);
  const markRead = readUnprovenVersion(dataDir);
  if (markRead.kind === "kept" && markRead.unproven.commit === running)
    return { kind: "unprovenAndStays", unproven: markRead.unproven };
  if (trialRead.kind === "open" && trialRead.trial.taken === running)
    return { kind: "onTrial", trial: trialRead.trial };
  if (trialRead.kind === "unreadable") return { kind: "cannotBeTold", why: trialRead.why };
  if (markRead.kind === "unreadable") return { kind: "cannotBeTold", why: markRead.why };
  return { kind: "nothingAgainstIt" };
}
