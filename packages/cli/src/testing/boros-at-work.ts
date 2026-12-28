import { setTimeout as sleep } from "node:timers/promises";
import { MS_PER_MINUTE } from "@boros/kernel";
import { acquireInstanceLock, workingIn } from "../installation/instance-lock.ts";
import { waitForSignalToStop } from "../installation/stop.ts";

const LOOK_AGAIN_MS = 10;
const LONGEST_AT_WORK_MS = 10 * MS_PER_MINUTE;

const dataDir = process.argv.at(-1) ?? "";
const told = waitForSignalToStop();
while (await workingIn(dataDir)) await sleep(LOOK_AGAIN_MS);
const lock = await acquireInstanceLock(dataDir);
const atWork = setTimeout(() => process.exit(), LONGEST_AT_WORK_MS);
await told;
clearTimeout(atWork);
lock.release();
