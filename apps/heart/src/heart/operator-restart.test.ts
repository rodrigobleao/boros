import { afterEach, describe, expect, it, vi } from "vitest";
import { setup, stopHeart } from "../../test/heart-setup";
import type { Heart } from "../heart";

afterEach(stopHeart);

type Reattached = Parameters<Heart["carryOn"]>[0];

/** A session that outlived a restart, with a turn that had just ended with `text`. */
const reattached = (role: string): Reattached =>
  ({
    info: { id: "s1", project: "app", kind: "head", role },
    turn: Promise.resolve({ isError: false, text: "done" }),
  }) as unknown as Reattached;

describe("sessions that outlive a heart restart (boros#793)", () => {
  it("lets a live operator finish its turn and end instead of carrying it on as a head chat", async () => {
    const t = setup({});
    const output = vi.spyOn(t.heart, "handleHeadOutput").mockResolvedValue(undefined as never);
    const finish = vi.spyOn(t.heart, "finishTurn").mockResolvedValue("finished");
    t.heart.carryOn(reattached("operator"));
    await t.heart.idle();
    expect(finish).toHaveBeenCalledTimes(1);
    expect(output).not.toHaveBeenCalled();
  });

  it("carries a head chat's turn on after the restart", async () => {
    const t = setup({});
    const output = vi.spyOn(t.heart, "handleHeadOutput").mockResolvedValue(undefined as never);
    const finish = vi.spyOn(t.heart, "finishTurn").mockResolvedValue("finished");
    t.heart.carryOn(reattached("head"));
    await t.heart.idle();
    expect(output).toHaveBeenCalledTimes(1);
    expect(finish).not.toHaveBeenCalled();
  });
});
