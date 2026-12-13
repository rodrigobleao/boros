import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import type { Heart } from "../heart";
import type { CardRunner } from "../pipeline/runner";
import { atReviewGate } from "../pipeline/runner/reviewing";
import { HeartUpdateDrain } from "./update-drain";

describe("a card in review at the turn gate (FIX-256)", () => {
  const project = { slug: "app" } as Project;
  const card = (id: string) => ({ id }) as Card;

  it("is not work the restart waits for while it waits between review rounds, and is again after", async () => {
    let open = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const runner = { atTurnGate: () => gate } as unknown as CardRunner;
    const heart = {
      runner,
      busyCards: () => ["app/APP-1", "app/APP-2"],
      cachedCard: () => ({ status: "review" }),
    } as unknown as Heart;
    const drain = new HeartUpdateDrain();
    expect(drain.inReview.call(heart)).toEqual(["app/APP-1", "app/APP-2"]);

    const waiting = atReviewGate(runner, project, card("APP-1"));
    expect(drain.inReview.call(heart)).toEqual(["app/APP-2"]);
    open();
    await waiting;
    expect(drain.inReview.call(heart)).toEqual(["app/APP-1", "app/APP-2"]);
  });
});
