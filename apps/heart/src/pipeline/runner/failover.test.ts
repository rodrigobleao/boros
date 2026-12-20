import { describe, expect, it } from "vitest";
import type { FailOver, SessionRoute } from "../../sessions/manager";
import { unreachableNotice } from "./failover";

const route = (ai: string, runtime: string): SessionRoute => ({
  ai,
  family: runtime,
  runtime,
  model: `${ai}-model`,
  sameFamily: false,
});

const failOver = (over: Partial<FailOver>): FailOver => ({
  from: route("codex-b", "codex"),
  to: route("fake-a", "fake"),
  cause: "unreachable",
  until: new Date("2026-12-08T12:10:00Z"),
  newlyResting: true,
  detail: "codex: command not found",
  ...over,
});

describe("the notice of a runtime that does not open", () => {
  it("carries the runtime's real stderr", () => {
    expect(unreachableNotice(failOver({}))?.body).toContain("codex: command not found");
  });

  it("is not sent again while the runtime already rests", () => {
    expect(unreachableNotice(failOver({ newlyResting: false }))).toBeNull();
  });

  it("is not sent for another cause", () => {
    expect(unreachableNotice(failOver({ cause: "auth" }))).toBeNull();
  });
});
