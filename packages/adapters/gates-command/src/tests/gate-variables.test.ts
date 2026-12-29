import { afterEach, expect, it, vi } from "vitest";
import { variablesOfBorosNamed } from "../gate-variables.ts";

afterEach(() => vi.unstubAllEnvs());

it("the variables that a gate is handed are those that boros has, and none for a name that it has not", () => {
  vi.stubEnv("PATH", "/bin");
  vi.stubEnv("HOME", undefined);

  expect(variablesOfBorosNamed(["PATH", "HOME"])).toStrictEqual({ PATH: "/bin" });
});
