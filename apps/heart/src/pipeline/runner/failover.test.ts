import { describe, expect, it } from "vitest";
import type { RestNotice } from "../../sessions/manager";
import { unreachableNotice } from "./failover";

const notice: RestNotice = {
  ai: "codex-b",
  runtime: "codex",
  model: "codex-b-model",
  until: new Date("2026-12-08T12:10:00Z"),
  detail: "codex: command not found",
};

describe("the notice of a runtime that does not open", () => {
  it("names the runtime and carries its real stderr", () => {
    const n = unreachableNotice(notice);
    expect(n.title).toBe("codex does not open");
    expect(n.body).toContain("codex: command not found");
  });
});
