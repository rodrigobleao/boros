import { renameSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";

const EXIT_CODE = 7;
const LASTS_MS = 60_000;

const [dir = "", manner = "waits", printed = ""] = process.argv.slice(2);

function leaveWhole(name, content) {
  writeFileSync(join(dir, `${name}.draft`), JSON.stringify(content));
  renameSync(join(dir, `${name}.draft`), join(dir, name));
}

function endOwnGroupAfterCodeOf(start) {
  leaveWhole("exit.json", { start, exitCode: EXIT_CODE });
  process.kill(process.pid, "SIGKILL");
}

writeSync(process.stdout.fd, printed);
if (manner !== "never-names-itself")
  leaveWhole("job.json", { pid: process.pid, startedAt: `tick ${process.pid}` });
if (manner === "leaves-result") leaveWhole("result.json", "done");
if (manner === "exits-with-7") process.exit(EXIT_CODE);
if (manner === "ends-its-group-after-code-7")
  endOwnGroupAfterCodeOf(process.env.BOROS_JOB_MARKS?.split(",").at(-1));
if (manner === "ends-its-group-after-code-of-another-start") endOwnGroupAfterCodeOf("another start");
setTimeout(() => {}, LASTS_MS);
