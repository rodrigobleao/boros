import { copyFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { RUNTIME_OF_THIS_BOROS } from "../updates/self-updates.ts";
import { programArgumentsOf, serviceFilesOf } from "./service-plist.ts";

const LAUNCHER_OF_THIS_BOROS = join(import.meta.dirname, "service-launcher.ts");

// why: a package.json above the data folder may say that a file that ends in .ts is CommonJS; held by "runs in a data folder under a package whose modules are CommonJS"
export const LAUNCHER_FILE = "service-launcher.mts";

// why: the service runs at every sign-in, so a flag of the session that installs it, as one that opens a debugger, is not copied; held by "starts node with the fixed flags alone, also from a session that was started with a debugging flag"
const NODE_FLAGS_OF_SERVICE: readonly string[] = ["--disable-warning=ExperimentalWarning"];

function pathOfLauncherIn(dataDir: string): string {
  return join(dataDir, LAUNCHER_FILE);
}

export function copyLauncherInto(dataDir: string): void {
  const draft = `${pathOfLauncherIn(dataDir)}.tmp`;
  copyFileSync(LAUNCHER_OF_THIS_BOROS, draft);
  // why: launchd may start the launcher that is there while the new one is written; held by "puts a new launcher in the place of the old one, and never writes over it"
  renameSync(draft, pathOfLauncherIn(dataDir));
}

export function commandOfLaunchedService(
  node: string,
  dataDir: string,
  flags: readonly string[],
  runtime: string = RUNTIME_OF_THIS_BOROS.folder,
): string[] {
  return [node, ...NODE_FLAGS_OF_SERVICE, pathOfLauncherIn(dataDir), runtime, ...flags];
}

export function isStartedThroughLauncher(list: string): boolean {
  return programArgumentsOf(list).includes(pathOfLauncherIn(serviceFilesOf(list).dataDir));
}
