import { IsolationSchema } from "@boros/application";
import { runRequest } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { optionsFor } from "../options.ts";

const deniedByIsolation = ["/home/ana/.ssh", "/data/boros.db"];
const isolation = IsolationSchema.parse({ deniedReadPaths: deniedByIsolation });

const request = runRequest({
  path: "/data/workspaces/books",
  route: { runtime: "claude", model: "claude-sonnet-5-5" },
  isolation,
});

const parts = {
  abort: new AbortController(),
  guide: undefined,
  resume: undefined,
  explainWhyNoCommandStarts: undefined,
  workingFolder: "/data/workspaces/books",
};

describe("the key file of the model that a variable names", () => {
  const ofBoros = { GOOGLE_APPLICATION_CREDENTIALS: "/keys/boros.json" };
  const ofProject = { GOOGLE_APPLICATION_CREDENTIALS: "/keys/project.json" };

  it.each([
    ["boros's environment brings it", ofBoros, {}, "/keys/boros.json"],
    ["the project's environment brings it", {}, ofProject, "/keys/project.json"],
    ["both bring one, and the session gets the project's", ofBoros, ofProject, "/keys/project.json"],
    [
      "its path is relative, and the session resolves it in the workspace",
      { GOOGLE_APPLICATION_CREDENTIALS: "keys/google.json" },
      {},
      "/data/workspaces/books/keys/google.json",
    ],
  ])("is denied to the shell when %s", (_case, environment, project, file) => {
    const options = optionsFor({ ...request, environment: project }, { ...parts, environment });
    expect(options.env).toEqual({ ...environment, ...project });
    expect(options.sandbox?.credentials?.files).toEqual([{ path: file, mode: "deny" }]);
    expect(options.sandbox?.filesystem?.denyRead).toEqual([...deniedByIsolation, file]);
  });

  it("is named once when the isolation denies it already", () => {
    const denied = { ...isolation, deniedReadPaths: ["/keys/boros.json", "/data/boros.db"] };
    const options = optionsFor({ ...request, isolation: denied }, { ...parts, environment: ofBoros });
    expect(options.sandbox?.credentials?.files).toEqual([{ path: "/keys/boros.json", mode: "deny" }]);
    expect(options.sandbox?.filesystem?.denyRead).toEqual(["/keys/boros.json", "/data/boros.db"]);
  });

  it.each([
    ["no variable names one", {}, {}],
    ["the variable is empty", { GOOGLE_APPLICATION_CREDENTIALS: "" }, {}],
    ["the project empties the variable of boros", ofBoros, { GOOGLE_APPLICATION_CREDENTIALS: "" }],
  ])("adds no denied file when %s", (_case, environment, project) => {
    const options = optionsFor({ ...request, environment: project }, { ...parts, environment });
    expect(options.sandbox?.credentials?.files).toEqual([]);
    expect(options.sandbox?.filesystem?.denyRead).toEqual(deniedByIsolation);
  });
});
