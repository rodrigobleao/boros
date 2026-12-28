import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project.ts";

const shop = { id: "shop", organization: "acme", repository: "/data/shop.git" };

describe("a gate that says it is unheld", () => {
  const unheld = { name: "sandbox", command: ["pnpm", "check:sandbox"], unheld: true };

  it("is read as it is written, beside gates that are held", () => {
    const { gates } = ProjectConfigSchema.parse({ ...shop, gates: [{ ...unheld, unheld: false }, unheld] });
    expect(gates.map((gate) => gate.unheld)).toEqual([false, true]);
  });

  it("is no command of the setup, which may not say it, whatever it says", () => {
    for (const said of [true, false]) {
      const setup = [{ ...unheld, unheld: said }];
      expect(ProjectConfigSchema.safeParse({ ...shop, setup }).error?.issues).toEqual([
        expect.objectContaining({ code: "unrecognized_keys", keys: ["unheld"], path: ["setup", 0] }),
      ]);
    }
  });

  it("is refused, and the file says why, in a project whose gates run in a container", () => {
    const container = { image: "shop-gates:3" };
    const held = { ...unheld, unheld: false };
    expect(ProjectConfigSchema.safeParse({ ...shop, container, gates: [held] }).success).toBe(true);
    expect(
      ProjectConfigSchema.safeParse({ ...shop, container, gates: [held, unheld] }).error?.issues,
    ).toEqual([
      {
        code: "custom",
        path: ["gates"],
        message:
          "An unheld gate runs on this machine with nothing holding it, so a project whose gates run in a container has none: leave out the container, or `unheld`.",
      },
    ]);
  });
});
