import { type ChildProcessByStdio, type SpawnSyncReturns, spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { afterEach, beforeEach } from "vitest";
import { installTestProject, TEST_POLICY_FILE, type TestInstallation } from "./installation.ts";

const BOROS = join(import.meta.dirname, "..", "..", "bin", "boros.mjs");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];

/** The files that every scenario of doctor names, in the folder of its installation. */
export const USUAL = ["--project", "project.json", "--data", "data", "--policy", "policy.yaml"];

/** What doctor finds of an installation with the scripted runtime, before anything was started in it. */
export const ALL_OK = [
  "ok     project file (shop)",
  "ok     policy file",
  "ok     node",
  "ok     installation",
  "ok     git",
  "ok     repository (shop)",
  "--     remote (shop)",
  "--     settings",
  "--     data folder",
  "--     disk",
  "--     database",
  "--     backups",
  "ok     lock",
  "ok     runtime scripted",
  "--     sandbox",
  "--     folders opened to write",
  "--     container (shop)",
  "--     GitHub (shop)",
  "--     notices (shop)",
  "--     service",
  "--     service log",
  "ok     listen address",
  "--     local ports",
];

/** The mark and the name at the start of each line of a finding: what was looked at, and how it is. */
export function marked(output: string): string[] {
  return output
    .split("\n")
    .filter((line) => /^(ok|WARN|WRONG|--) /.test(line))
    .map((line) => line.slice(0, 35).trimEnd());
}

/**
 * A new installation of the project shop for each test, with its project file and the policy of the
 * tests, and the real `boros` program to run in its folder.
 */
export function doctorBench(): {
  installed(): TestInstallation;
  boros(...args: string[]): SpawnSyncReturns<string>;
  startBoros(...args: string[]): ChildProcessByStdio<null, Readable, null>;
} {
  let installed: TestInstallation | undefined;
  beforeEach(async () => {
    installed = await installTestProject();
    writeFileSync(join(installed.folder, "project.json"), JSON.stringify(installed.project));
    writeFileSync(join(installed.folder, "policy.yaml"), TEST_POLICY_FILE);
    // The service of whoever runs the tests is none of this installation's: it gets a home of its own.
    mkdirSync(join(installed.folder, "home"));
  });
  afterEach(() => installed?.remove());
  const current = (): TestInstallation => {
    if (installed === undefined) throw new Error("The bench of doctor is used outside of a test.");
    return installed;
  };
  const placeOfBoros = () => ({
    cwd: current().folder,
    env: { ...process.env, HOME: join(current().folder, "home") },
  });
  return {
    installed: current,
    boros: (...args) =>
      spawnSync(process.execPath, [...NODE_FLAGS, BOROS, ...args], { ...placeOfBoros(), encoding: "utf8" }),
    startBoros: (...args) =>
      spawn(process.execPath, [...NODE_FLAGS, BOROS, ...args], {
        ...placeOfBoros(),
        stdio: ["ignore", "pipe", "inherit"],
      }),
  };
}
