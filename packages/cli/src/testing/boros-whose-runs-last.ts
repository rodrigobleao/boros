import { readFileSync } from "node:fs";
import { ProjectConfigSchema } from "@boros/application";
import { work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { loadSettings } from "../installation/settings.ts";
import { adaptersOverFolder } from "./adapters-over-folder.ts";

const [projectFile = "", policyFile = "", dataDir = ""] = process.argv.slice(2);
const project = ProjectConfigSchema.parse(JSON.parse(readFileSync(projectFile, "utf8")));
const app = compose({ dataDir, project, settings: loadSettings(dataDir, policyFile) });
await work({ ...app, runtime: adaptersOverFolder(dataDir).runtime }, dataDir);
