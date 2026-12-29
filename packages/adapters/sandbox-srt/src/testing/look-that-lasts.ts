import { IsolationSchema } from "@boros/application";
import { lookAtSandbox } from "../sandbox-look.ts";
import { holdNodeUntilFileIsThere } from "./holder-that-waits.ts";

const [pidFile = "", goFile = ""] = process.argv.slice(2);
const sandbox = holdNodeUntilFileIsThere(pidFile, goFile);
const look = await lookAtSandbox(IsolationSchema.parse({}), { probe: { sandbox } });
process.stdout.write(JSON.stringify(look));
