import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { joinJob } from "@boros/jobs";
import { MS_PER_MINUTE } from "@boros/kernel";

const LASTING_MS = MS_PER_MINUTE;

const KEEPS_WRITING = `
  const fs = require("node:fs");
  const [folder, note] = process.argv.slice(1);
  setInterval(() => {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(folder + "/draft", "");
    if (!fs.existsSync(note)) fs.writeFileSync(note, process.ppid + " " + process.pid);
  }, 5);
  setTimeout(() => process.exit(), ${LASTING_MS});`;

const [folderToWriteIn = "", noteOfWriter = "", folderOfJob = ""] = process.argv.slice(2);
joinJob(folderOfJob);
spawn(process.execPath, ["-e", KEEPS_WRITING, folderToWriteIn, noteOfWriter], { stdio: "ignore" });
await sleep(LASTING_MS);
