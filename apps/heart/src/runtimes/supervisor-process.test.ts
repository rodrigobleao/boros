import { describe, expect, it } from "vitest";
import { relayedInspector } from "./supervisor-process";

describe("inspector tools in the session supervisor", () => {
  it("offers the tools the heart named, each answered by the heart", async () => {
    const calls: Array<{ tool: string; input: unknown }> = [];
    const tools = relayedInspector(["inspect_cards"], {
      call: async (tool, input) => {
        calls.push({ tool, input });
        return "from the heart";
      },
    });
    expect(tools.map((t) => t.name)).toEqual(["inspect_cards"]);
    expect(tools[0]?.description.length).toBeGreaterThan(0);
    expect(await tools[0]?.handler({ status: "ready" })).toBe("from the heart");
    expect(calls).toEqual([{ tool: "inspect_cards", input: { status: "ready" } }]);
  });

  it("leaves out a tool a newer heart names that this supervisor cannot describe", () => {
    const tools = relayedInspector(["inspect_cards", "inspect_from_the_future"], {
      call: async () => "",
    });
    expect(tools.map((t) => t.name)).toEqual(["inspect_cards"]);
  });

  it("offers a card rescue round its rescue_history tool, answered by the heart", async () => {
    const calls: Array<{ tool: string; input: unknown }> = [];
    const tools = relayedInspector(["rescue_history"], {
      call: async (tool, input) => {
        calls.push({ tool, input });
        return "from the heart";
      },
    });
    expect(tools.map((t) => t.name)).toEqual(["rescue_history"]);
    expect(tools[0]?.description.length).toBeGreaterThan(0);
    expect(await tools[0]?.handler({ section: "decisions" })).toBe("from the heart");
    expect(calls).toEqual([{ tool: "rescue_history", input: { section: "decisions" } }]);
  });
});
