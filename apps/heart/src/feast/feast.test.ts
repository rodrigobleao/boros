import { describe, expect, it } from "vitest";
import { maskSecrets } from "../transcripts/mask";
import { nextProject } from "./allocate";

describe("nextProject (weighted fair share by cost)", () => {
  it("gives the slot to the project furthest below its share", () => {
    const next = nextProject([
      { project: "rn", share: 60, cost: 70, eating: true, hasStartable: true },
      { project: "web", share: 40, cost: 30, eating: true, hasStartable: true },
    ]);
    expect(next).toBe("web");
  });

  it("lends the share of a project with nothing to start", () => {
    expect(
      nextProject([
        { project: "rn", share: 60, cost: 10, eating: true, hasStartable: false },
        { project: "web", share: 40, cost: 90, eating: true, hasStartable: true },
      ]),
    ).toBe("web");
  });

  it("ignores projects that are not eating", () => {
    expect(
      nextProject([{ project: "rn", share: 100, cost: 0, eating: false, hasStartable: true }]),
    ).toBeNull();
  });
});

describe("maskSecrets", () => {
  it("masks common secret formats", () => {
    const text = `ANTHROPIC=sk-ant-api03-abcdefghijklmnopqrstuv token ghp_${"a".repeat(36)} password=hunter2hunter`;
    const out = maskSecrets(text);
    expect(out).not.toContain("sk-ant-api03");
    expect(out).not.toContain("ghp_");
    expect(out).toContain("password=[REDACTED]");
  });
});
