import { runRequest } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { ScriptedRuntime } from "../scripted-runtime.ts";

const runtime = new ScriptedRuntime();
const path = "/no-folder-is-needed";
const scripted = runRequest({ path, instructions: JSON.stringify({ actions: [] }) });

describe("the session of the scripted runtime", () => {
  it("is named after the run, and is the one that a run picks up when it picks one up", async () => {
    expect((await runtime.start(scripted)).session).toBe("scripted-run-1");
    const { session } = await runtime.start({ ...scripted, session: "scripted-run-0" });
    expect(session).toBe("scripted-run-0");
  });

  it("is neither said nor reported by research, whose folder goes away with it", async () => {
    const said: string[] = [];
    const research = runRequest({ path, purpose: "research", access: "web", session: "earlier" });
    const report = await runtime.start(research, new AbortController().signal, (each) => said.push(each));
    expect(said).toEqual([]);
    expect(report).not.toHaveProperty("session");
  });
});
