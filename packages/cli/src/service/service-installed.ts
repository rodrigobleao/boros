import { existsSync, readFileSync } from "node:fs";
import { agentOf, type Machine, SUPPORTED_PLATFORM } from "./service.ts";

export function installedServiceList(machine: Machine): string | undefined {
  const { file } = agentOf(machine);
  if (machine.platform !== SUPPORTED_PLATFORM || !existsSync(file)) return undefined;
  return readFileSync(file, "utf8");
}
