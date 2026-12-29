import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commandOfLaunchedService, copyLauncherInto } from "../service/service-launcher-copy.ts";
import { followStartedProgram, type StartOfEntry } from "./entry-on-trial.ts";

export const FLAGS_OF_SERVE = ["--data", "a folder", "--listen", "127.0.0.1:1"];

const SAYS_HOW_IT_WAS_STARTED = (name: string) =>
  `console.log(JSON.stringify([${JSON.stringify(name)}, process.execArgv, process.argv.slice(2)]));`;

export type StandInEntries = { readonly serve?: string; readonly judge?: string };

export type LauncherBench = {
  readonly root: string;
  readonly dataDir: string;
  readonly runtime: string;
  readonly previous: string;
  readonly trialFile: string;
  writeVersion(folder: string, entries?: StandInEntries): void;
  openTrial(): void;
  start(command?: readonly string[]): StartOfEntry;
  remove(): void;
};

export function openLauncherBench(): LauncherBench {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-launcher-")));
  const dataDir = join(root, "data");
  const runtime = join(root, "boros");
  const trialFile = join(dataDir, "update-trial.json");
  mkdirSync(dataDir);
  copyLauncherInto(dataDir);
  return {
    root,
    dataDir,
    runtime,
    previous: `${runtime}.previous`,
    trialFile,
    writeVersion: (folder, { serve = "", judge } = {}) => {
      const entries = { "boros.mjs": serve, ...(judge === undefined ? {} : { "boros-on-trial.mjs": judge }) };
      for (const [name, script] of Object.entries(entries)) {
        const entry = join(folder, "packages/cli/bin", name);
        mkdirSync(dirname(entry), { recursive: true });
        writeFileSync(
          entry,
          `import { rmSync, writeFileSync } from "node:fs";\n${SAYS_HOW_IT_WAS_STARTED(`${folder}: ${name}`)}\n${script}\n`,
        );
      }
    },
    openTrial: () => writeFileSync(trialFile, "a trial"),
    start: (command = commandOfLaunchedService(process.execPath, dataDir, FLAGS_OF_SERVE, runtime)) => {
      const [program = "", ...args] = command;
      return followStartedProgram(spawn(program, args, { cwd: dataDir, stdio: "pipe" }));
    },
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}
