import type { Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { claudeLoggedIn } from "./claude";
import { codexLoggedIn } from "./codex";
import { FakeAdapter } from "./fake";
import { runtimeHealth } from "./health";
import type { RuntimeAdapter } from "./types";

const tiers = (model: string) => ({ reasoning: model, standard: model, fast: model });
const runtimes: Settings["runtimes"] = {
  claude: { enabled: true, tiers: tiers("opus"), models: ["claude-custom"] },
  codex: { enabled: false, tiers: tiers("default") },
  fake: { enabled: false, tiers: tiers("fake") },
};

function adapter(over: Partial<RuntimeAdapter>): RuntimeAdapter {
  const fake = new FakeAdapter();
  return {
    id: "claude",
    status: () => fake.status(),
    start: (opts) => fake.start(opts),
    ...over,
  };
}

async function claude(over: Partial<RuntimeAdapter>) {
  const [tool] = await runtimeHealth({ claude: adapter(over) }, runtimes, () => true);
  return tool;
}

describe("runtime health", () => {
  it("reports a logged-in tool as ready, with the adapter's models and the configured ones", async () => {
    expect(await claude({ models: ["fable", "opus"], loggedIn: async () => true })).toEqual({
      runtime: "claude",
      enabled: true,
      isolated: true,
      state: "ready",
      loggedIn: true,
      version: "fake-1.0.0",
      detail: "test double",
      models: ["fable", "opus", "claude-custom"],
    });
  });

  it("reports a logged-out tool", async () => {
    expect(await claude({ loggedIn: async () => false })).toMatchObject({
      state: "logged_out",
      loggedIn: false,
    });
  });

  it("reports a tool that is not installed without asking for its login", async () => {
    const tool = await claude({
      status: async () => ({ installed: false, version: null, detail: "not found" }),
      loggedIn: async () => {
        throw new Error("asked");
      },
    });
    expect(tool).toMatchObject({ state: "not_installed", loggedIn: null, detail: "not found" });
  });

  it("reports an unknown state when the tool cannot tell or its check fails", async () => {
    expect(await claude({})).toMatchObject({ state: "unknown", loggedIn: null });
    const failed = await claude({
      loggedIn: async () => {
        throw new Error("boom");
      },
    });
    expect(failed).toMatchObject({ state: "unknown", detail: "health check failed: boom" });
  });

  it("reads only the login from Claude Code's auth status", () => {
    expect(claudeLoggedIn('{"loggedIn":true,"authMethod":"x"}')).toBe(true);
    expect(claudeLoggedIn('{"loggedIn":false}')).toBe(false);
    expect(claudeLoggedIn("unknown command")).toBeNull();
    expect(claudeLoggedIn("{}")).toBeNull();
  });

  it("reads Codex's login status", () => {
    expect(codexLoggedIn(0, "Logged in using ChatGPT")).toBe(true);
    expect(codexLoggedIn(1, "Not logged in")).toBe(false);
    expect(codexLoggedIn(2, "unrecognized subcommand")).toBeNull();
  });
});
