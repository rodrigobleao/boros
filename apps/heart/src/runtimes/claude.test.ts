import { describe, expect, it } from "vitest";
import { claudeOptions } from "./claude";
import type { StartOptions } from "./types";

function options(extra: Partial<StartOptions> = {}): StartOptions {
  return {
    cwd: "/work",
    model: "default",
    level: "investigator",
    instructions: "",
    readDirs: [],
    skillDirs: [],
    allowWebSearch: false,
    sandbox: {
      writable: [],
      readable: ["/work"],
      deniedReads: [],
      allowedDomains: [],
      allowedCommands: [],
      allowCommands: false,
      env: {},
    },
    ...extra,
  };
}

describe("Claude adapter tool-less sessions", () => {
  it("allows no tool and denies every built-in one when noTools is set", () => {
    const o = claudeOptions(options({ noTools: true, allowWebSearch: true }), null);
    expect(o.allowedTools).toEqual([]);
    expect(o.disallowedTools).toEqual(
      expect.arrayContaining(["Read", "Glob", "Grep", "Bash", "Skill", "Write", "Edit"]),
    );
  });

  it("keeps the level's tools when noTools is not set", () => {
    const o = claudeOptions(options(), null);
    expect(o.allowedTools).toEqual(["Read", "Glob", "Grep", "Bash", "Skill"]);
  });
});

describe("Claude adapter .claude/ files", () => {
  it("grants a fang no Write or Edit rule on any .claude/ path", () => {
    const o = claudeOptions(
      options({ level: "executor", sandbox: { ...options().sandbox, writable: ["/work"] } }),
      null,
    );
    expect(o.allowedTools).toEqual(["Read", "Glob", "Grep", "Write", "Edit", "Bash", "Skill", "TodoWrite"]);
    expect((o.allowedTools ?? []).some((t) => t.includes(".claude"))).toBe(false);
  });
});
