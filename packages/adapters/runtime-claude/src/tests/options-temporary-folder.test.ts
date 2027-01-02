import { runRequest } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { optionsFor } from "../options.ts";

const request = runRequest({ path: "/data/workspaces/books", route: { runtime: "claude" } });
const research = { ...request, purpose: "research" as const };

const ORDINARY = { PATH: "/usr/bin", HOME: "/home/ana" };
const FOLDER = "/var/tmp-of-machine/boros-0123456789abcdef";

const parts = {
  abort: new AbortController(),
  environment: ORDINARY,
  guide: undefined,
  resume: undefined,
  explainWhyNoCommandStarts: undefined,
  workingFolder: "/data/workspaces/books",
};

const EACH_ACCESS = [
  { access: "write" as const, asked: request, fromProject: { CI: "1" } },
  { access: "read" as const, asked: request, fromProject: { CI: "1" } },
  { access: "web" as const, asked: research, fromProject: {} },
];

const EACH_PROJECT = [
  { sets: "neither variable", environment: { CI: "1" } },
  {
    sets: "both to something else",
    environment: { CI: "1", TMPDIR: "/tmp/of-project", CLAUDE_CODE_TMPDIR: "/tmp/of-project-too" },
  },
  { sets: "both empty", environment: { CI: "1", TMPDIR: "", CLAUDE_CODE_TMPDIR: "" } },
];

const EACH_MACHINE = [
  { machine: "sets no CLAUDE_CODE_TMPDIR", ofMachine: {} },
  { machine: "sets CLAUDE_CODE_TMPDIR", ofMachine: { CLAUDE_CODE_TMPDIR: "/tmp/of-machine" } },
];

const EACH_CASE = EACH_ACCESS.flatMap((run) =>
  EACH_PROJECT.flatMap((project) => EACH_MACHINE.map((machine) => ({ ...run, ...project, ...machine }))),
);

describe("the temporary folder of the process of a run", () => {
  it.each(EACH_CASE)(
    "is the one of a session with the access $access, when the project sets $sets and the machine $machine",
    ({ access, asked, environment, fromProject, ofMachine }) => {
      const ofProcess = { ...ORDINARY, ...ofMachine, TMPDIR: FOLDER };
      const { env } = optionsFor({ ...asked, access, environment }, { ...parts, environment: ofProcess });
      expect(env).toStrictEqual({
        ...ORDINARY,
        ...fromProject,
        TMPDIR: FOLDER,
        CLAUDE_CODE_TMPDIR: FOLDER,
      });
    },
  );

  it.each(EACH_ACCESS)("opens nothing more to a run with the access $access", ({ access, asked }) => {
    const inFolder = { ...parts, environment: { ...ORDINARY, TMPDIR: FOLDER } };
    const { sandbox, settings, disallowedTools } = optionsFor({ ...asked, access }, inFolder);
    const without = optionsFor({ ...asked, access }, parts);
    expect(sandbox).toEqual(without.sandbox);
    expect(settings).toEqual(without.settings);
    expect(disallowedTools).toEqual(without.disallowedTools);
  });

  it.each(EACH_ACCESS)(
    "is not named to a run with the access $access when the process has an empty name for it",
    ({ access, asked, fromProject }) => {
      const ofProcess = { ...ORDINARY, TMPDIR: "" };
      const ofRun = { ...asked, access, environment: { CI: "1" } };
      const { env } = optionsFor(ofRun, { ...parts, environment: ofProcess });
      expect(env).toStrictEqual({ ...ORDINARY, ...fromProject });
    },
  );

  it.each([
    { process: "has none", ofProcess: ORDINARY },
    { process: "has an empty name for it", ofProcess: { ...ORDINARY, TMPDIR: "" } },
  ])("leaves the variables of the project as they are when the process $process", ({ ofProcess }) => {
    const environment = { TMPDIR: "/tmp/of-project", CLAUDE_CODE_TMPDIR: "/tmp/of-project-too" };
    const { env } = optionsFor({ ...request, environment }, { ...parts, environment: ofProcess });
    expect(env).toStrictEqual({ ...ORDINARY, ...environment });
  });
});
