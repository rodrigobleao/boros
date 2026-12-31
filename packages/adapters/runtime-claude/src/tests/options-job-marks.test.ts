import { runRequest } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { optionsFor } from "../options.ts";

const request = runRequest({ path: "/data/workspaces/books", route: { runtime: "claude" } });
const research = { ...request, purpose: "research" as const };

const ORDINARY = { PATH: "/usr/bin", HOME: "/home/ana" };
const MARKS = "11aa-outer,5f0c-run";

const parts = {
  abort: new AbortController(),
  environment: ORDINARY,
  guide: undefined,
  resume: undefined,
  explainWhyNoCommandStarts: undefined,
  workingFolder: "/data/workspaces/books",
};
const inJob = { ...parts, environment: { ...ORDINARY, BOROS_JOB_MARKS: MARKS } };

const EACH_ACCESS = [
  { access: "write" as const, asked: request, fromProject: { CI: "1" } },
  { access: "read" as const, asked: request, fromProject: { CI: "1" } },
  { access: "web" as const, asked: research, fromProject: {} },
];

const EACH_PROJECT = [
  { gives: "no variable of that name", environment: { CI: "1" } },
  { gives: "another value for it", environment: { CI: "1", BOROS_JOB_MARKS: "of-the-project" } },
  { gives: "an empty value for it", environment: { CI: "1", BOROS_JOB_MARKS: "" } },
];

const EACH_CASE = EACH_ACCESS.flatMap((run) => EACH_PROJECT.map((project) => ({ ...run, ...project })));

describe("the marks of the job that a run is", () => {
  it.each(EACH_CASE)(
    "reach Claude Code and its shell in a run with the access $access, when the project gives $gives",
    ({ access, asked, environment, fromProject }) => {
      const { env, sandbox } = optionsFor({ ...asked, access, environment }, inJob);
      expect(env).toEqual({ ...ORDINARY, ...fromProject, BOROS_JOB_MARKS: MARKS });
      expect(sandbox?.credentials?.envVars?.map(({ name }) => name)).not.toContain("BOROS_JOB_MARKS");
    },
  );

  it.each(EACH_CASE)(
    "are none in a run with the access $access that is no job, when the project gives $gives",
    ({ access, asked, environment, fromProject }) => {
      const { env } = optionsFor({ ...asked, access, environment }, parts);
      expect(env).toStrictEqual({ ...ORDINARY, ...fromProject });
    },
  );
});
