import { spawn } from "node:child_process";
import { writeSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { writeWhole } from "../job-files.ts";
import { joinJob } from "../member.ts";

const EXIT_CODE = 7;
const LASTS_MS = 60_000;

const [dir = "", manner = "waits", pidFile = ""] = process.argv.slice(2);
joinJob(dir);
if (manner === "exits") {
  writeSync(process.stdout.fd, "about to exit\n");
  process.exit(EXIT_CODE);
}
if (manner === "throws") throw new Error("a fault that nobody caught");
if (manner === "waits-with-child") {
  const lasting = `setTimeout(() => {}, ${LASTS_MS})`;
  writeWhole(pidFile, spawn(process.execPath, ["-e", lasting], { stdio: "ignore" }).pid);
}
await sleep(LASTS_MS);
