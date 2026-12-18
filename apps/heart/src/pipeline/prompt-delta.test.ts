import { describe, expect, it } from "vitest";
import { type DeltaContext, PromptDeltas } from "./prompt-delta";

const FACTS = `### Related cards (from boros, fetched now)\n${"- APP-2 Rework the shell: done, merged into origin/main as abc123\n".repeat(4)}`;
const ctx: DeltaContext = {
  branch: "feat/x",
  pr: 12,
  acceptance: ["it works", "it is fast"],
  writeScope: ["src/**"],
};
const retry = (findings: string) => `The review requested changes:\n${findings}\n\n${FACTS}`;

/** A session that already took its first turn. */
function told() {
  const deltas = new PromptDeltas();
  deltas.turn("s1", "Implement this card now.", ctx).commit();
  return deltas;
}

describe("a delta turn", () => {
  it("sends the whole turn to a session with no record", () => {
    const turn = new PromptDeltas().turn("s1", retry("1. a"), ctx);

    expect(turn.delta).toBe(false);
    expect(turn.text).toBe(retry("1. a"));
  });

  it("sends the whole turn again to a session that was forgotten", () => {
    const deltas = told();
    deltas.turn("s1", retry("1. a"), ctx).commit();
    deltas.forget("s1");

    const turn = deltas.turn("s1", retry("1. b"), ctx);

    expect(turn.delta).toBe(false);
    expect(turn.text).toContain("Related cards");
  });

  it("leaves out a section already sent unchanged and keeps the new findings", () => {
    const deltas = told();
    deltas.turn("s1", retry("1. a"), ctx).commit();

    const turn = deltas.turn("s1", retry("1. a different finding"), ctx);

    expect(turn.delta).toBe(true);
    expect(turn.text).toContain("1. a different finding");
    expect(turn.text).not.toContain("merged into origin/main");
    expect(turn.text).toContain("left out: Related cards");
  });

  it("is at least 30% smaller than the full retry turn, and records both sizes", () => {
    const deltas = told();
    deltas.turn("s1", retry("1. a"), ctx).commit();

    const turn = deltas.turn("s1", retry("1. b"), ctx);
    console.info(`retry turn: ${turn.fullSize} characters in full, ${turn.size} as a delta`);

    expect(turn.fullSize).toBe(retry("1. b").length);
    expect(turn.size).toBe(turn.text.length);
    expect(turn.size).toBeLessThanOrEqual(turn.fullSize * 0.7);
  });

  it("sends a section again when it changed", () => {
    const deltas = told();
    deltas.turn("s1", retry("1. a"), ctx).commit();

    const turn = deltas.turn("s1", retry("1. a").replace("done", "blocked"), ctx);

    expect(turn.text).toContain("blocked");
  });

  it("sends the full new text of a changed acceptance criterion", () => {
    const deltas = told();

    const turn = deltas.turn("s1", "Go on.", { ...ctx, acceptance: ["it works", "it is fast and small"] });

    expect(turn.text).toContain("1. it works");
    expect(turn.text).toContain("2. it is fast and small");
    expect(turn.text).not.toContain("Write scope (changed");
  });

  it("sends the full new text of a changed write scope", () => {
    const deltas = told();

    const turn = deltas.turn("s1", "Go on.", { ...ctx, writeScope: ["src/**", "docs/a.md"] });

    expect(turn.text).toContain("- src/**");
    expect(turn.text).toContain("- docs/a.md");
  });

  it("names the branch, the pull request and the hard constraints", () => {
    const turn = told().turn("s1", "Go on.", ctx);

    expect(turn.text).toContain("feat/x");
    expect(turn.text).toContain("PR #12");
    expect(turn.text).toContain("write scope and the Constitution rules");
  });

  it("sends a section again when its turn was never accepted", () => {
    const deltas = told();
    deltas.turn("s1", retry("1. a"), ctx);

    const turn = deltas.turn("s1", retry("1. a"), ctx);

    expect(turn.text).toContain("merged into origin/main");
  });
});
