import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  type Finding,
  type Installed,
  type ProjectConfig,
  ProjectConfigSchema,
  saidBy,
} from "@boros/application";
import { parse } from "yaml";
import { z } from "zod";
import { POLICY_FILE } from "../constants.ts";
import { isolationWhereLinksLead } from "./known-places.ts";
import { settingsFrom } from "./settings.ts";

/** The files that the command line names: the ones of the projects, the policy, and the data folder that may hold one. */
export type FilesNamed = {
  readonly dataDir: string;
  readonly projectFiles: readonly string[];
  readonly policyFile: string | undefined;
};

/** What reading them gave: what was found of each file, and what there is to look at with what could be read. */
export type FilesRead = { readonly findings: Finding[]; readonly installed: Installed };

const PROJECT_FILE = "project file";

/** Where the keys of a project file are said, for whoever has to write or correct one. */
const KEYS_ARE_LISTED = "`boros` with no argument lists what a project file may name.";

/** What a schema found wrong, one thing a line, each with the key it is about. Anything else failed with words of its own. */
function saidOf(failure: unknown): string {
  if (!(failure instanceof z.ZodError)) return saidBy(failure);
  return failure.issues.map((issue) => `${issue.path.join(".") || "the file"}: ${issue.message}`).join("\n");
}

/** One project file: the project it says, or what is wrong with it. */
function projectAt(file: string): { readonly finding: Finding; readonly project?: ProjectConfig } {
  const about = { name: PROJECT_FILE, where: resolve(file) };
  let text: string;
  try {
    // unobservable: encoding: JSON.parse turns a Buffer into the same text, so "utf8" changes nothing here.
    text = readFileSync(about.where, "utf8");
  } catch (failure) {
    const advice = `Name with --project a file that is there and can be read: a JSON document that says what the project is. ${KEYS_ARE_LISTED}`;
    const seen = "The project file cannot be read.";
    return { finding: { ...about, status: "wrong", seen, said: saidBy(failure), advice } };
  }
  let written: unknown;
  try {
    written = JSON.parse(text);
  } catch (failure) {
    const advice = "Correct it where the message says: a project file is one JSON object.";
    const seen = "The project file is not a JSON document.";
    return { finding: { ...about, status: "wrong", seen, said: saidBy(failure), advice } };
  }
  const read = ProjectConfigSchema.safeParse(written);
  if (!read.success) {
    const count = read.error.issues.length;
    const seen = `The project file does not read as a project: ${count === 1 ? "one thing is" : `${count} things are`} wrong with it.`;
    const advice = `Correct each key that is named. ${KEYS_ARE_LISTED}`;
    return { finding: { ...about, status: "wrong", seen, said: saidOf(read.error), advice } };
  }
  // Git is told the repository by name, so its path must not depend on where boros was started.
  const project = { ...read.data, repository: resolve(read.data.repository) };
  const seen = `The project file reads as the project ${project.id}.`;
  return { finding: { ...about, project: project.id, status: "ok", seen }, project };
}

/** What is told when the command line names no project at all. */
const NO_PROJECT: Finding = {
  name: PROJECT_FILE,
  status: "wrong",
  seen: "No project file was named, and boros works on a project.",
  advice: `Name one with --project <project.json>. ${KEYS_ARE_LISTED}`,
};

export type Machine = { readonly home: string; readonly execPath: string };

/** The policy file that is named, or the one of the data folder: the settings it says, or what is wrong with it. */
function policyAt(
  { dataDir, policyFile }: FilesNamed,
  machine: Machine,
  projects: readonly ProjectConfig[],
): Pick<FilesRead, "findings"> & Omit<Installed, "projects"> {
  const where = resolve(policyFile ?? join(dataDir, POLICY_FILE));
  const about = { name: "policy file" };
  const absent = policyFile === undefined && !existsSync(where);
  try {
    const settings = settingsFrom(absent ? {} : parse(readFileSync(where, "utf8")));
    const { policy, isolation } = settings;
    const repositories = projects.map((project) => project.repository);
    const onThisMachine = isolationWhereLinksLead(isolation, { dataDir, machine, repositories });
    const finding: Finding = absent
      ? {
          ...about,
          status: "absent",
          seen: "No policy file is named and the data folder holds none: boros works under its defaults.",
        }
      : { ...about, where, status: "ok", seen: "The policy file reads as a policy." };
    const { isolationToCome } = settings;
    const writtenIsolation = { isolation, isolationToCome };
    return { findings: [finding], policy, isolation: onThisMachine, writtenIsolation, policyFile: where };
  } catch (failure) {
    const seen = "The policy file does not read as a policy.";
    const advice =
      "Correct what is named. A key that boros does not know is refused, so check how each one is spelled.";
    return { findings: [{ ...about, where, status: "wrong", seen, said: saidOf(failure), advice }] };
  }
}

/**
 * Reads the files that the command line names, and never fails for what one of them holds: a file
 * that is missing or wrong is a finding, and what the other files say is still looked at.
 */
export function readFiles(
  named: FilesNamed,
  machine: Machine = { home: homedir(), execPath: process.execPath },
): FilesRead {
  const read = named.projectFiles.map(projectAt);
  const projects = read.flatMap((each) => each.project ?? []);
  const { findings, ...settings } = policyAt(named, machine, projects);
  return {
    findings: [...(read.length === 0 ? [NO_PROJECT] : read.map((each) => each.finding)), ...findings],
    installed: {
      ...settings,
      projects,
      ...(projects.length < read.length ? { hasProjectNotRead: true } : {}),
    },
  };
}
