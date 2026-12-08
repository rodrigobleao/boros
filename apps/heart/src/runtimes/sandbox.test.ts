import { describe, expect, it } from "vitest";
import { claudeOptions } from "./claude";
import { codexArgs } from "./codex";
import type { PermissionLevel, StartOptions } from "./types";

const caches = ["/stores/app/pnpm", "/stores/app/npm"];
const env = { npm_config_store_dir: "/stores/app/pnpm", npm_config_cache: "/stores/app/npm" };

function options(level: PermissionLevel): StartOptions {
  const executor = level === "executor";
  return {
    cwd: "/work",
    model: "default",
    level,
    instructions: "",
    readDirs: [],
    skillDirs: [],
    allowWebSearch: false,
    sandbox: {
      writable: executor ? ["/work", ...caches] : [],
      readable: ["/work"],
      deniedReads: [],
      allowedDomains: [],
      allowedCommands: [],
      allowCommands: level !== "planner",
      env: executor ? env : {},
    },
  };
}

describe("Claude adapter cache dirs", () => {
  it("makes them writable and passes the variables on top of the heart's environment", () => {
    const o = claudeOptions(options("executor"), null);
    expect(o.sandbox?.filesystem?.allowWrite).toEqual(["/work", ...caches]);
    expect(o.env).toMatchObject({ ...env, PATH: process.env.PATH });
  });

  it("leaves the environment alone when there are none", () => {
    expect(claudeOptions(options("investigator"), null).env).toBeUndefined();
  });
});

describe("Claude adapter effort", () => {
  it("passes the session's effort to the runtime", () => {
    expect(claudeOptions({ ...options("planner"), model: "fable", effort: "high" }, null)).toMatchObject({
      model: "fable",
      effort: "high",
    });
  });

  it("leaves the runtime's default effort when the session sets none", () => {
    expect(claudeOptions(options("planner"), null)).not.toHaveProperty("effort");
  });
});

describe("Codex adapter cache dirs", () => {
  it("adds them as writable roots and sets the variables, also when resuming", () => {
    for (const session of [null, "s1"]) {
      const args = codexArgs(options("executor"), session, "go");
      expect(args).toContain(`sandbox_workspace_write.writable_roots=${JSON.stringify(caches)}`);
      expect(args).toContain('shell_environment_policy.set.npm_config_cache="/stores/app/npm"');
      expect(args.slice(session ? -3 : -1)).toEqual(session ? ["resume", "s1", "go"] : ["go"]);
    }
  });

  it("adds nothing for a read-only session", () => {
    const args = codexArgs(options("investigator"), null, "go");
    expect(args).toContain("read-only");
    expect(args).not.toContain("-c");
  });
});
