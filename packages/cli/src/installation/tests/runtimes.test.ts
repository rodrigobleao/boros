import { runRequest } from "@boros/application/testing";
import { NO_USAGE } from "@boros/kernel";
import { ClaudeQuota, ClaudeRuntime } from "@boros/runtime-claude";
import { ScriptedRuntime } from "@boros/runtime-scripted";
import { describe, expect, it } from "vitest";
import { RUNTIMES, runtimeFor } from "../runtimes.ts";

/** A request whose route names a runtime. Nothing here carries it out in a workspace. */
function routedTo(runtime: string) {
  return runRequest({ path: "memory://stream-1", route: { runtime } });
}

describe("the runtimes, by the name that a route gives them", () => {
  it("gives the adapter of Claude for claude, and the one that follows a script for scripted", async () => {
    expect(await runtimeFor(routedTo("claude"))).toBeInstanceOf(ClaudeRuntime);
    expect(await runtimeFor(routedTo("scripted"))).toBeInstanceOf(ScriptedRuntime);
  });

  it("fails the run whose route names a runtime that does not exist, and says which ones there are", async () => {
    const request = routedTo("nobody");
    const runtime = await runtimeFor(request);

    expect(await runtime.start(request, new AbortController().signal, () => {})).toEqual({
      ending: {
        kind: "failed",
        why: "There is no runtime named nobody. The ones that exist are: claude, scripted.",
      },
      usage: NO_USAGE,
    });
  });

  it("reads the quota of Claude with what its adapter offers, and has no quota to read of a script", async () => {
    expect(await RUNTIMES["claude"]?.quota?.()).toBeInstanceOf(ClaudeQuota);
    expect(RUNTIMES["scripted"]?.quota).toBeUndefined();
  });

  it("has one reader of the quota of Claude for the whole process, so that readings asked together share it", async () => {
    const first = await RUNTIMES["claude"]?.quota?.();
    expect(await RUNTIMES["claude"]?.quota?.()).toBe(first);
  });
});
