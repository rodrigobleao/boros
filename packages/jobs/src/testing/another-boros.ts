import { fileURLToPath } from "node:url";
import { reapJob, startJob } from "../control.ts";
import { nodeJob } from "../exec.ts";

const DIES_WITHOUT_RESULT = fileURLToPath(new URL("./dies-without-result.ts", import.meta.url));

const [dir = "", asked = ""] = process.argv.slice(2);
if (asked === "starts-job") await startJob(dir, nodeJob(DIES_WITHOUT_RESULT, [dir]));
if (asked === "ends-job") await reapJob(dir);
