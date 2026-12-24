import { joinJob } from "@boros/jobs";

joinJob(process.argv.at(-1) ?? "").finish({ outcome: "done" });
