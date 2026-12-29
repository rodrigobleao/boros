import type { Isolation } from "@boros/application";
import type { MachineOfLook } from "../look-folders.ts";
import { lookAtSandbox, type SandboxLook } from "../sandbox-look.ts";
import type { PartsOfProbe } from "../sandbox-probe.ts";
import { listenerThatHears, type PlayedSandbox, runnerThatPlays } from "./played-probe.ts";

export const START_OF_THIS_PROCESS = "start of the process of this test";

export function machineOver(
  temporaryFolder: string,
  more: Partial<MachineOfLook> = {},
): Partial<MachineOfLook> {
  return {
    temporaryFolder: () => temporaryFolder,
    ownStart: () => START_OF_THIS_PROCESS,
    startOf: async (pid) => (pid === process.pid ? START_OF_THIS_PROCESS : undefined),
    ...more,
  };
}

export type PlayedLook = {
  readonly sandbox: PlayedSandbox;
  readonly isWordHeard?: boolean;
  readonly platform?: NodeJS.Platform;
  readonly machine?: Partial<MachineOfLook>;
};

export function lookThatPlays(temporaryFolder: string, played: PlayedLook) {
  const { sandbox, isWordHeard = false, platform = "darwin", machine } = played;
  const { asked, runJob } = runnerThatPlays(sandbox);
  const { listen } = listenerThatHears(isWordHeard);
  const probe: Partial<PartsOfProbe> = { platform, runJob, listen };
  const look = (isolation: Isolation): Promise<SandboxLook> =>
    lookAtSandbox(isolation, { machine: machineOver(temporaryFolder, machine), probe });
  return { asked, look };
}
