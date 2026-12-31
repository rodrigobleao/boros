import { IsolationSchema } from "@boros/application";
import { runRequest } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { optionsFor } from "../options.ts";

const workspace = "/data/workspaces/books";
const parts = {
  abort: new AbortController(),
  environment: {},
  guide: undefined,
  resume: undefined,
  explainWhyNoCommandStarts: () => undefined,
  workingFolder: workspace,
};

describe("what Claude Code asks boros before each call of a tool", () => {
  it("is asked for every tool, and a call is refused too when the question fails", () => {
    const { hooks } = optionsFor(runRequest({ path: workspace }), parts);
    expect(hooks).toEqual({ PreToolUse: [{ hooks: [expect.any(Function)], onFailure: "block" }] });
  });

  it("is nothing for a run whose folders nobody watches", () => {
    const options = optionsFor(runRequest({ path: workspace }), {
      ...parts,
      explainWhyNoCommandStarts: undefined,
    });
    expect(options).not.toHaveProperty("hooks");
  });
});

describe("a path of the policy that lies in the workspace by its relative name", () => {
  const isolation = IsolationSchema.parse({
    writablePaths: ["node_modules/.cache", "../../cache", "~/cache", "/caches/pnpm"],
    readablePaths: ["vendor", "../tools", "/opt/tools"],
  });

  it("is not opened again, since a link that a command left there would open what it leads to", () => {
    const request = runRequest({ path: workspace, isolation });
    const reads = ["../tools", "/opt/tools", "../../cache", "~/cache", "/caches/pnpm"];
    expect(optionsFor(request, parts).sandbox?.filesystem).toMatchObject({
      allowWrite: [workspace, "../../cache", "~/cache", "/caches/pnpm"],
      allowRead: reads,
    });
    expect(optionsFor({ ...request, access: "read" }, parts).sandbox?.filesystem).toMatchObject({
      allowWrite: [],
      allowRead: reads,
    });
  });
});
