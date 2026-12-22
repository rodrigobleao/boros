import { setTimeout as sleep } from "node:timers/promises";
import { joinJob } from "../member.ts";

/**
 * A program that is started as a job and works until it is told to stop. With the word `says` it
 * then leaves a last word as its result, as a run says what it consumed. With the word `deaf` it
 * does not listen at all, and has to be ended.
 */
const [dir = "", manner = "says"] = process.argv.slice(2);
const job = joinJob(dir);
if (manner === "says") {
  job.stopped.addEventListener("abort", () => job.finish({ lastWord: "what it consumed" }));
}
await sleep(60_000);
