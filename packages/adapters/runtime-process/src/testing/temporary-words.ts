import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { RunRequest } from "@boros/application";
import { MS_PER_MINUTE } from "@boros/kernel";
import { LEFT_BY_RUN, noteOfRun, TARGET_OF_LINK } from "./notes-of-run.ts";

const LOOK_AGAIN_MS = 25;

const KEEPS_WRITING = `
  const fs = require("node:fs");
  const [folder, note] = process.argv.slice(1);
  setInterval(() => {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(folder + "/draft", "");
    if (fs.existsSync(note)) return;
    fs.writeFileSync(note + ".tmp", String(process.pid));
    fs.renameSync(note + ".tmp", note);
  }, 5);
  setTimeout(() => process.exit(), ${MS_PER_MINUTE});`;

async function waitForFile(path: string): Promise<void> {
  while (!existsSync(path)) await sleep(LOOK_AGAIN_MS);
}

async function listenOnSocketIn(folder: string): Promise<void> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(join(folder, "run.sock"), resolve);
  });
  server.close();
}

function leaveClosedFolderIn(folder: string): void {
  const closed = join(folder, "closed");
  mkdirSync(closed);
  writeFileSync(join(closed, "draft"), "");
  chmodSync(closed, 0o500);
}

async function startWriterIn(folder: string, note: string): Promise<void> {
  spawn(process.execPath, ["-e", KEEPS_WRITING, folder, note], { stdio: "ignore", detached: true });
  await waitForFile(note);
}

export async function actInTemporaryFolder(word: string, request: RunRequest): Promise<void> {
  const own = process.env["TMPDIR"] ?? "";
  const leaveNote = (name: string, words: string) => {
    const note = noteOfRun(request, name);
    writeFileSync(`${note}.tmp`, words);
    renameSync(`${note}.tmp`, note);
  };
  if (word === "look") {
    const names = readdirSync(own);
    writeFileSync(join(own, LEFT_BY_RUN), "");
    leaveNote("found", [own, ...names].join("\n"));
  }
  if (word === "variables") leaveNote("variables", JSON.stringify(process.env));
  if (word === "await") await waitForFile(noteOfRun(request, "go"));
  if (word === "close") leaveClosedFolderIn(own);
  if (word === "listen") await listenOnSocketIn(own);
  if (word === "writer") await startWriterIn(own, noteOfRun(request, "writer"));
  if (word === "link") {
    rmdirSync(own);
    symlinkSync(join(request.workspace.path, TARGET_OF_LINK), own);
    leaveNote("linked", own);
  }
}
