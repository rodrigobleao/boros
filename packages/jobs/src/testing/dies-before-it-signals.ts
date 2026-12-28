import { reapJob } from "../control.ts";

const [dir = ""] = process.argv.slice(2);
process.kill = () => process.exit(9);
await reapJob(dir);
