import { joinJob } from "../member.ts";

const [dir = "", manner = "finishes"] = process.argv.slice(2);
const job = joinJob(dir);
if (manner === "finishes") job.finish("done");
