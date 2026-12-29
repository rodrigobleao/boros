import { join } from "node:path";
import { saidBy } from "@boros/application";
import { MS_PER_SECOND } from "@boros/kernel";
import { FIRST_PASS_FILE } from "../constants.ts";
import { findLivingProcessNamedIn } from "../installation/instance-lock.ts";
import { runProgramWithinTimeLimit } from "../shared/limited-command.ts";
import { describeWhatDoctorFoundWrong } from "./put-back.ts";
import { commandLineOfVersionIn } from "./runtime-folders.ts";
import type { RuntimeOfBoros } from "./self-updates.ts";
import type { ServedVersion } from "./served-version.ts";
import { findLastAnswerOfDoctor } from "./update-rehearsal.ts";

const API_ANSWER_TIMEOUT_MS = 10 * MS_PER_SECOND;

export type LookAtVersion = (served: ServedVersion, stop: AbortSignal) => Promise<string | undefined>;

export type VersionLookedAt = {
  readonly dataDir: string;
  readonly runtime: RuntimeOfBoros;
  readonly flags: readonly string[];
  readonly healthUrl: string;
  readonly answerTimeoutMs?: number;
};

function lookForFirstPass({ dataDir }: VersionLookedAt): LookAtVersion {
  return async (served) => {
    try {
      const named = await findLivingProcessNamedIn(join(dataDir, FIRST_PASS_FILE));
      return named !== undefined && named.pid === served.pid ? undefined : "No pass of its work ended well.";
    } catch (failure) {
      return `Whether a pass of its work ended well could not be read: ${saidBy(failure)}`;
    }
  };
}

function askApiForHealth({
  healthUrl,
  answerTimeoutMs = API_ANSWER_TIMEOUT_MS,
}: VersionLookedAt): LookAtVersion {
  return async (_served, stop) => {
    try {
      const signal = AbortSignal.any([stop, AbortSignal.timeout(answerTimeoutMs)]);
      const answer = await fetch(healthUrl, { signal });
      await answer.body?.cancel();
      return answer.ok ? undefined : `Its API answered ${answer.status} at ${healthUrl}.`;
    } catch (failure) {
      return `Its API did not answer at ${healthUrl}: ${saidBy(failure)}`;
    }
  };
}

function askDoctorOfVersion({ runtime, flags }: VersionLookedAt): LookAtVersion {
  return async (_served, stop) => {
    const { succeeded, output } = await runProgramWithinTimeLimit({
      program: runtime.node,
      args: [commandLineOfVersionIn(runtime.folder), "doctor", "--json", ...flags],
      timeoutMs: runtime.timeoutsMs.doctor,
      stop,
    });
    const answer = findLastAnswerOfDoctor(output);
    const foundNothingWrong = answer?.findings.every(({ status }) => status !== "wrong");
    if (succeeded && foundNothingWrong) return undefined;
    return `Its doctor did not say that it can work here:\n${describeWhatDoctorFoundWrong(output)}`;
  };
}

export function looksFromCheapest(version: VersionLookedAt): readonly LookAtVersion[] {
  return [lookForFirstPass(version), askApiForHealth(version), askDoctorOfVersion(version)];
}
