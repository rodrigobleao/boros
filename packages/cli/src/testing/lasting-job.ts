import { setTimeout as sleep } from "node:timers/promises";
import { joinJob } from "@boros/jobs";
import { MS_PER_MINUTE } from "@boros/kernel";

const LASTING_MS = 10 * MS_PER_MINUTE;

joinJob(process.argv.at(-1) ?? "");
await sleep(LASTING_MS);
