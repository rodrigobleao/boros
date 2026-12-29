import { tmpdir } from "node:os";
import { IsolationSchema, ProjectConfigSchema } from "@boros/application";
import { TEST_POLICY } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { SandboxCheckup } from "../checkup.ts";
import { lookThatPlays } from "../testing/played-look.ts";
import { SANDBOX_OF_MACOS } from "../testing/played-probe.ts";

const PROJECT = { id: "shop", organization: "acme", repository: "/shop.git" };

describe("a look at an installation that holds nothing in the sandbox", () => {
  it.each([
    { where: "open", ofProject: {}, isolation: IsolationSchema.parse({ gates: "open" }) },
    {
      where: "in a container",
      ofProject: { container: { image: "node:24" } },
      isolation: IsolationSchema.parse({}),
    },
  ])("runs nothing, asks nothing and makes no folder, when the gates run $where", async (installed) => {
    const calls: string[] = [];
    const { asked, look } = lookThatPlays(tmpdir(), {
      sandbox: SANDBOX_OF_MACOS,
      machine: {
        temporaryFolder: () => {
          calls.push("a folder was made");
          return tmpdir();
        },
      },
    });
    const needs = async () => {
      calls.push("the system was asked");
      return { errors: [], warnings: [] };
    };
    const found = await new SandboxCheckup(["claude"], needs, look).examine({
      projects: [ProjectConfigSchema.parse({ ...PROJECT, ...installed.ofProject })],
      policy: { ...TEST_POLICY, routes: { ...TEST_POLICY.routes, implement: { runtime: "scripted" } } },
      isolation: installed.isolation,
    });
    expect(found).toMatchObject([{ name: "sandbox", status: "absent" }]);
    expect(calls).toEqual([]);
    expect(asked).toEqual([]);
  });
});
