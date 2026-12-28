import { describe, expect, it } from "vitest";
import { IsolationSchema, overlap } from "../run-contract.ts";

describe("two paths", () => {
  it("overlap when they are the same, or one holds the other", () => {
    expect(overlap("/home/ana/.nvm", "/home/ana/.nvm")).toBe(true);
    expect(overlap("/home/ana/.nvm", "/home/ana/.nvm/versions")).toBe(true);
    expect(overlap("/home/ana/.nvm/versions", "/home/ana/.nvm")).toBe(true);
    expect(overlap("/home/ana/.nvm/", "/home/ana/.nvm")).toBe(true);
    expect(overlap("/home/ana/.nvm", "/home/ana/.nvm//")).toBe(true);
  });

  it("do not overlap because one name starts with the other", () => {
    expect(overlap("/home/ana/.nvm", "/home/ana/.nvmrc")).toBe(false);
    expect(overlap("/home/ana", "/home/anabel")).toBe(false);
    expect(overlap("/home/ana/.nvm", "/home/ana/.ssh")).toBe(false);
  });
});

describe("what a run may read outside its workspace", () => {
  const denied = ["/home/ana/.ssh", "/home/ana/.config/gh"];
  const reading = (readablePaths: string[]) =>
    IsolationSchema.safeParse({ readablePaths, deniedReadPaths: denied });

  it("is nothing unless something opens it", () => {
    expect(IsolationSchema.parse({}).readablePaths).toEqual([]);
  });

  it("may be a folder that touches nothing that is denied", () => {
    expect(reading(["/home/ana/.nvm/versions/node/v24.5.0", "/opt/tools"]).success).toBe(true);
  });

  it("may not be a denied path, lie in one, or hold one: opening it would open the denied one", () => {
    for (const path of ["/home/ana/.ssh", "/home/ana/.ssh/keys", "/home/ana/.config", "/home/ana", "/"]) {
      const result = reading(["/opt/tools", path]);
      expect(result.success, path).toBe(false);
      expect(result.error?.issues[0]).toMatchObject({
        path: ["readablePaths"],
        message: "A path that a run may read holds, or lies in, one that no run may read.",
      });
    }
  });
});
