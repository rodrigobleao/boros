import { describe, expect, it } from "vitest";

declare const dockerIsThere: boolean;

it.skipIf(!dockerIsThere)("runs where the machine has what it needs", () => {
  expect(dockerIsThere).toBe(true);
});

describe.runIf(dockerIsThere)("a group that runs where the machine has what it needs", () => {
  it("runs inside it", () => {
    expect(dockerIsThere).toBe(true);
  });
});

it.todo("names a test that is still to be written");
