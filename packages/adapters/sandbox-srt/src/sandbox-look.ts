import { type Isolation, saidBy } from "@boros/application";
import {
  clearFoldersOfEndedLooks,
  MACHINE_THAT_LOOKS,
  type MachineOfLook,
  makeFolderOfLook,
  removeFolderOrTellWhy,
} from "./look-folders.ts";
import { type PartsOfProbe, probeSandbox, type SandboxProbe } from "./sandbox-probe.ts";

export type SandboxLook = {
  readonly probe: SandboxProbe;
  readonly notCleared: readonly string[];
};

export type PartsOfLook = {
  readonly machine: Partial<MachineOfLook>;
  readonly probe: Partial<PartsOfProbe>;
};

export async function lookAtSandbox(
  isolation: Isolation,
  parts: Partial<PartsOfLook> = {},
): Promise<SandboxLook> {
  const machine = { ...MACHINE_THAT_LOOKS, ...parts.machine };
  const notCleared: string[] = [];
  try {
    notCleared.push(...(await clearFoldersOfEndedLooks(machine)));
    const folder = makeFolderOfLook(machine);
    const probe = await probeSandbox(folder, isolation, parts.probe);
    notCleared.push(...(await removeFolderOrTellWhy(folder, machine)));
    return { probe, notCleared };
  } catch (error) {
    return { probe: { kind: "could-not-be-made", why: saidBy(error) }, notCleared };
  }
}
