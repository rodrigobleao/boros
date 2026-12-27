import { ExecSpecSchema, runCommand } from "../exec.ts";

const [dir = "", spec = ""] = process.argv.slice(2);
await runCommand(dir, ExecSpecSchema.parse(JSON.parse(spec)));
