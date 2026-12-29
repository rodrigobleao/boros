import { basename } from "node:path";
import { LINE_OF_STARTED_COMMAND } from "../probe-outcomes.ts";
import type { PartsOfProbe } from "../sandbox-probe.ts";

const LONGER_THAN_ANY_TEST_MS = 600_000;

const TRY_THAT_WAS_REFUSED = `console.log(${JSON.stringify(LINE_OF_STARTED_COMMAND)}); process.exitCode = 1;`;

function scriptThatWaits(pidFile: string, goFile: string, script: string): string {
  return `
    const { existsSync, writeFileSync } = require("node:fs");
    writeFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");
    const looks = setInterval(() => {
      if (!existsSync(${JSON.stringify(goFile)})) return;
      clearInterval(looks);
      ${script}
    }, 20);
  `;
}

export function holdNodeUntilFileIsThere(pidFile: string, goFile: string): PartsOfProbe["sandbox"] {
  return () => () => (command, dir) => {
    const lasting = { ...command, timeoutMs: LONGER_THAN_ANY_TEST_MS };
    const job = basename(dir);
    if (job === "git") return lasting;
    const [flag = "", script = ""] = command.args;
    const inItsPlace = job === "node" ? scriptThatWaits(pidFile, goFile, script) : TRY_THAT_WAS_REFUSED;
    return { ...lasting, args: [flag, inItsPlace] };
  };
}
