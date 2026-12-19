import type { Incident } from "@boros/shared";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { OperatorView } from "../../../../packages/shared/src/operator";
import type { InspectorTool } from "../inspector/types";
import { operatorRoutes } from "../server/operator-routes";
import { commandOf, OPERATOR_TYPE_PREFIX, OperatorShadow, scoreProposal } from "./shadow";

const T0 = Date.parse("2026-12-10T10:00:00Z");

function setup(promoteAfter = 3) {
  const kv = new Map<string, string>();
  const warnings: string[] = [];
  const shadow = new OperatorShadow({
    kv: { get: (key) => kv.get(key) ?? null, set: (key, value) => kv.set(key, value) },
    now: () => new Date(T0),
    promoteAfter: () => promoteAfter,
    warn: (line) => warnings.push(line),
  });
  let next = 1;
  const incident = (detector = "bursts"): Pick<Incident, "id" | "detector" | "project"> => ({
    id: next++,
    detector,
    project: "app",
  });
  /** One incident of `detector` whose operator proposed `proposed`, closed with `ran` having run. */
  const handle = (proposed: string[], ran: string[], detector = "bursts", escalated = false) => {
    const i = incident(detector);
    for (const command of proposed) shadow.propose(i, `boros_${command}`);
    return shadow.close({ incident: i, ran, escalated });
  };
  return { kv, shadow, incident, handle, warnings };
}

/** A tool that counts its runs. */
function tool(name: string) {
  const runs: unknown[] = [];
  const t: InspectorTool = {
    name,
    description: "test tool",
    input: z.object({}),
    readOnly: false,
    handler: async (input) => {
      runs.push(input);
      return `${name} ran`;
    },
  };
  return { tool: t, runs };
}

describe("operator shadow mode", () => {
  it("starts every incident type in shadow mode", () => {
    expect(setup().shadow.mode("bursts")).toBe("shadow");
  });

  it("records a call in shadow mode as the proposal and runs nothing", async () => {
    const t = setup();
    const i = t.incident();
    const retry = tool("boros_retry_card");
    const [wrapped] = t.shadow.tools(i, [retry.tool]);
    const answer = await wrapped?.handler({ card: "app#1" });
    expect(retry.runs).toEqual([]);
    expect(answer).toContain("not run: the operator is in shadow mode");
    expect(t.shadow.close({ incident: i, ran: [], escalated: false })?.proposed).toEqual(["retry_card"]);
  });

  it("runs a call in acting mode and records it as the proposal", async () => {
    const t = setup(1);
    t.handle(["retry_card"], ["retry_card"]);
    expect(t.shadow.mode("bursts")).toBe("acting");
    const i = t.incident();
    const retry = tool("boros_retry_card");
    const [wrapped] = t.shadow.tools(i, [retry.tool]);
    expect(await wrapped?.handler({ card: "app#1" })).toBe("boros_retry_card ran");
    expect(retry.runs).toEqual([{ card: "app#1" }]);
    expect(t.shadow.close({ incident: i, ran: ["retry_card"], escalated: false })?.proposed).toEqual([
      "retry_card",
    ]);
  });

  it("scores a proposal hit, miss or no-proposal against the commands that ran", () => {
    expect(scoreProposal(["retry_card"], ["retry_card", "bite"])).toBe("hit");
    expect(scoreProposal(["retry_card", "set_priority"], ["retry_card"])).toBe("miss");
    expect(scoreProposal([], ["retry_card"])).toBe("no-proposal");
    expect(commandOf("boros_retry_card")).toBe("retry_card");
  });

  it("promotes a type after N consecutive hits", () => {
    const t = setup(3);
    expect(t.handle(["retry_card"], ["retry_card"])?.score).toBe("hit");
    t.handle(["retry_card"], ["retry_card"]);
    expect(t.shadow.mode("bursts")).toBe("shadow");
    t.handle(["retry_card"], ["retry_card"]);
    expect(t.shadow.mode("bursts")).toBe("acting");
    expect(t.shadow.mode("flapping")).toBe("shadow");
  });

  it("restarts the count of consecutive hits after a miss in shadow mode", () => {
    const t = setup(3);
    t.handle(["retry_card"], ["retry_card"]);
    t.handle(["retry_card"], ["retry_card"]);
    expect(t.handle(["cancel_card"], ["retry_card"])?.score).toBe("miss");
    t.handle(["retry_card"], ["retry_card"]);
    t.handle(["retry_card"], ["retry_card"]);
    expect(t.shadow.mode("bursts")).toBe("shadow");
    t.handle(["retry_card"], ["retry_card"]);
    expect(t.shadow.mode("bursts")).toBe("acting");
  });

  it("neither counts nor breaks the streak with no proposal", () => {
    const t = setup(2);
    t.handle(["retry_card"], ["retry_card"]);
    expect(t.handle([], ["retry_card"])?.score).toBe("no-proposal");
    t.handle(["retry_card"], ["retry_card"]);
    expect(t.shadow.mode("bursts")).toBe("acting");
    expect(t.shadow.view().types[0]).toMatchObject({ hits: 2, misses: 0 });
  });

  it("demotes an acting type on a miss", () => {
    const t = setup(1);
    t.handle(["retry_card"], ["retry_card"]);
    expect(t.shadow.mode("bursts")).toBe("acting");
    expect(t.handle(["retry_card", "set_priority"], ["retry_card"])?.score).toBe("miss");
    expect(t.shadow.mode("bursts")).toBe("shadow");
  });

  it("scores an escalated incident in acting mode as a miss and demotes its type", () => {
    const t = setup(1);
    t.handle(["retry_card"], ["retry_card"]);
    expect(t.handle(["retry_card"], ["retry_card"], "bursts", true)?.score).toBe("miss");
    expect(t.shadow.mode("bursts")).toBe("shadow");
  });

  it("scores an incident once", () => {
    const t = setup(3);
    const i = t.incident();
    t.shadow.propose(i, "boros_retry_card");
    expect(t.shadow.close({ incident: i, ran: ["retry_card"], escalated: false })?.score).toBe("hit");
    expect(t.shadow.close({ incident: i, ran: ["retry_card"], escalated: false })).toBeNull();
    expect(t.shadow.view().types[0]).toMatchObject({ hits: 1 });
  });

  it("reads a corrupt record as a fresh one and warns", () => {
    const t = setup(3);
    t.kv.set(`${OPERATOR_TYPE_PREFIX}bursts`, "{not json");
    expect(t.shadow.mode("bursts")).toBe("shadow");
    expect(t.warnings[0]).toContain("operator.type.bursts is not JSON");
  });
});

describe("GET /api/operator", () => {
  it("shows per incident type its mode, hits, misses and last proposals", async () => {
    const t = setup(2);
    t.handle(["retry_card"], ["retry_card"], "bursts");
    t.handle(["retry_card"], ["retry_card"], "bursts");
    t.handle(["cancel_card"], ["retry_card"], "flapping");
    const app = new Hono();
    operatorRoutes(app, { view: () => t.shadow.view() });
    const r = await app.request("/api/operator");
    expect(r.status).toBe(200);
    const body = (await r.json()) as OperatorView;
    expect(body.promoteAfter).toBe(2);
    expect(body.types.map(({ detector, mode, hits, misses }) => ({ detector, mode, hits, misses }))).toEqual([
      { detector: "bursts", mode: "acting", hits: 2, misses: 0 },
      { detector: "flapping", mode: "shadow", hits: 0, misses: 1 },
    ]);
    expect(body.types[1]?.proposals).toEqual([
      {
        incident: 3,
        project: "app",
        closedAt: new Date(T0).toISOString(),
        mode: "shadow",
        proposed: ["cancel_card"],
        ran: ["retry_card"],
        score: "miss",
      },
    ]);
    expect(body.types[0]?.proposals.map((p) => p.incident)).toEqual([2, 1]);
  });

  it("lists the mode rows the incidents page reads", () => {
    const t = setup(2);
    t.handle(["retry_card"], ["retry_card"], "bursts");
    expect(t.shadow.modes()).toEqual([{ detector: "bursts", mode: "shadow", hits: 1, misses: 0 }]);
  });
});
