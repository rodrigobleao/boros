import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { joinJob } from "../member.ts";

/**
 * A program that is started as a job and takes its time to say who it is: it waits for a file named
 * `go` in its folder. Then it names itself, leaves a file to show that it went on, and ends well.
 * A test uses it to tell a job to stop at the one moment that is hard to hit by chance.
 */
const dir = process.argv.at(-1) ?? "";
while (!existsSync(join(dir, "go"))) await sleep(10);
const job = joinJob(dir);
writeFileSync(join(dir, "went-on"), "");
job.finish({ exitCode: 0, timedOut: false });
