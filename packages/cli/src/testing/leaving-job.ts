import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { joinJob } from "@boros/jobs";
import { startStubbornNodeScript } from "@boros/jobs/testing";
import { MS_PER_MINUTE } from "@boros/kernel";

const LASTING_MS = 10 * MS_PER_MINUTE;

const [pidFile = "", folder = ""] = process.argv.slice(2);
joinJob(folder);
spawn(process.execPath, ["-e", startStubbornNodeScript(pidFile)], { stdio: "ignore" });
await sleep(LASTING_MS);
