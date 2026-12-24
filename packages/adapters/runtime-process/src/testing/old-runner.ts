import { joinJob } from "@boros/jobs";

/**
 * The process of a run as a boros of another version leaves it, for the tests of this package: it
 * ends with a result, in a form that this version does not read as a report.
 */
joinJob(process.argv.at(-1) ?? "").finish({ outcome: "done" });
