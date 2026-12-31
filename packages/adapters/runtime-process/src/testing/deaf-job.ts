import { setTimeout as sleep } from "node:timers/promises";
import { joinJob } from "@boros/jobs";
import { MS_PER_MINUTE } from "@boros/kernel";

joinJob(process.argv.at(-1) ?? "");
await sleep(MS_PER_MINUTE);
