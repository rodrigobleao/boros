import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project.ts";

const named = { name: "mutation", command: ["pnpm", "mutation", "--again"], timeoutMs: 600_000 };

const readNaming = (wrongChanges?: object) =>
  ProjectConfigSchema.safeParse({
    id: "shop",
    organization: "acme",
    repository: "/data/shop.git",
    remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
    checks: { repository: "acme/shop", ...(wrongChanges && { wrongChanges }) },
  });

describe("the check that makes wrong changes, in the project file", () => {
  it("is named only when the project says so", () => {
    expect(readNaming().data?.checks).not.toHaveProperty("wrongChanges");
  });

  it("is read as it is written, and has five minutes when it says no time", () => {
    const { timeoutMs: _, ...untimed } = named;
    expect(readNaming(named).data?.checks?.wrongChanges).toStrictEqual(named);
    expect(readNaming(untimed).data?.checks?.wrongChanges).toStrictEqual({ ...named, timeoutMs: 300_000 });
  });

  it.each([
    ["no name", { ...named, name: undefined }],
    ["a name longer than a gate has", { ...named, name: "m".repeat(61) }],
    ["no command", { ...named, command: undefined }],
    ["a command with no words", { ...named, command: [] }],
    ["less time than a gate may have", { ...named, timeoutMs: 999 }],
    ["more time than a gate may have", { ...named, timeoutMs: 1_800_001 }],
    ["whether it is certain, which `certain` of the checks says", { ...named, certain: true }],
  ])("is refused with %s", (_what, wrongChanges) => {
    expect(readNaming(wrongChanges).success).toBe(false);
  });
});
