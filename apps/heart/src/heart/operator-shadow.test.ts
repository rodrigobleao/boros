import { afterEach, describe, expect, it } from "vitest";
import { setup, stopHeart } from "../../test/heart-setup";
import type { InspectorTool } from "../inspector/types";
import { OPERATOR_PROPOSAL_PREFIX } from "../operator/shadow";
import type { StartOptions } from "../runtimes/types";

afterEach(stopHeart);

const OPERATOR = "You are the boros operator";
const isOperator = (opts: StartOptions) => opts.instructions.includes(OPERATOR);

describe("the running operator's shadow mode (boros#1489, ADR 0087)", () => {
  it("records an enabled operator's action call as a proposal and runs nothing until its type is promoted", async () => {
    let tools: InspectorTool[] = [];
    const t = setup({
      respond: (opts) => {
        if (!isOperator(opts)) return "ok";
        tools = opts.inspector ?? [];
        return "Nothing more to do.";
      },
    });
    t.settings.update({
      routing: { matrix: { operator: t.settings.get().routing.matrix.head } },
      incidents: { operator: { enabled: true } },
    });
    const now = t.heart.now().toISOString();
    const [change] = t.heart.incidents.follow(
      {
        raised: [
          {
            detector: "bursts",
            key: "app",
            project: "app",
            card: null,
            severity: "critical" as const,
            summary: "bursts saw a problem in app",
            evidence: { events: [], facts: { blocked: 3 } },
            openedAt: now,
            seenAt: now,
          },
        ],
        cleared: [],
      },
      [],
    );
    await t.heart.eventConsumers.idle();
    await t.heart.operator.idle();

    const retry = tools.find((tool) => tool.name.endsWith("retry_card"));
    expect(retry).toBeDefined();
    const answer = await retry?.handler({ card: "APP-1" });

    expect(answer).toContain("shadow mode");
    expect(t.heart.operatorShadow.mode("bursts")).toBe("shadow");
    const stored = t.heart.d.db.kvGet(`${OPERATOR_PROPOSAL_PREFIX}${change?.incident.id}`);
    expect(stored).toContain("retry_card");
  });
});
