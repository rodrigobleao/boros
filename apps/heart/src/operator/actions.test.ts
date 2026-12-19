import { describe, expect, it } from "vitest";
import type { HeadAction } from "../sessions/protocol";
import { incidentReason, OPERATOR_ACTIONS, operatorTools } from "./actions";
import type { OperatorActed } from "./report";

const incident = { id: 3, detector: "bursts" };

/** Operator tools over a runner that records what it was asked to run. */
function tools(hold: () => string | null = () => null) {
  const ran: HeadAction[] = [];
  const acted: OperatorActed[] = [];
  const list = operatorTools({
    incident,
    run: async (action) => {
      ran.push(action);
      return `${action.action} done.`;
    },
    hold,
    acted: (call) => acted.push(call),
  });
  const call = (name: string, input: unknown) => {
    const tool = list.find((t) => t.name === name);
    if (!tool) throw new Error(`no tool ${name}`);
    return tool.handler(input);
  };
  return { list, ran, acted, call };
}

describe("operatorTools", () => {
  it("gives the operator exactly its fixed set of head action tools", () => {
    expect(
      tools()
        .list.map((t) => t.name)
        .sort(),
    ).toEqual(OPERATOR_ACTIONS.map((a) => `boros_${a}`).sort());
    expect(tools().list.some((t) => t.name === "boros_bask" || t.name === "boros_reply_fang")).toBe(false);
  });

  it("runs an action with the incident as its reason and records the call", async () => {
    const t = tools();
    const answer = await t.call("boros_retry_card", { card: "APP-1", reason: "the fixture is fixed" });
    expect(answer).toBe("retry_card done.");
    expect(t.ran).toEqual([
      expect.objectContaining({ action: "retry_card", reason: "Incident #3 (bursts): the fixture is fixed" }),
    ]);
    expect(t.acted).toEqual([{ tool: "boros_retry_card", result: "retry_card done." }]);
  });

  it("notes the incident in the description of a card it files", async () => {
    const t = tools();
    const answer = await t.call("boros_create_cards", {
      cards: [
        {
          id: "NEW-1",
          title: "Fix the fixture",
          repo: "web",
          type: "fix",
          backlog: "near-term",
          description: "It breaks.",
        },
      ],
    });
    expect(answer).toBe("create_cards done.");
    const [made] = t.ran;
    expect(made?.action).toBe("create_cards");
    const description = made?.action === "create_cards" ? made.cards[0]?.description : undefined;
    expect(description).toContain("Filed by the operator for incident #3 (bursts).");
  });

  it("refuses every call while the operator is held, and runs nothing", async () => {
    const t = tools(() => "the kill switch covers app");
    const answer = await t.call("boros_retry_card", { card: "APP-1", reason: "x" });
    expect(answer).toMatch(/refused: the operator is stopped \(the kill switch covers app\)/);
    expect(t.ran).toEqual([]);
    expect(t.acted).toHaveLength(1);
  });
});

describe("incidentReason", () => {
  it("keeps within the longest reason a head action accepts", () => {
    expect(incidentReason(incident, "x".repeat(3_000))).toHaveLength(2_000);
    expect(incidentReason(incident, "  ")).toBe("Incident #3 (bursts): no reason given");
  });
});
