import { describe, expect, it } from "vitest";
import { mortal } from "./deaths.ts";
import { FakeWorld, TEST_PROJECT } from "./fakes.ts";
import { stream } from "./requests.ts";
import { runRequest } from "./runtime-contract.ts";

/**
 * Whether a call came back. The world of these tests answers without waiting for anything outside,
 * so a call that has not come back after many turns of the event loop never will.
 */
async function outcomeOf(call: Promise<unknown>): Promise<"returned" | "never returned"> {
  let returned = false;
  void call.then(() => {
    returned = true;
  });
  for (let turn = 0; turn < 100; turn++) await Promise.resolve();
  return returned ? "returned" : "never returned";
}

const label = { ask: 1, step: 0, attempt: 1, title: "Add the model" };

describe("a process that dies at a call to the outside world", () => {
  it("never gets the answer of that call, and the world saw it only if it died after", async () => {
    const before = new FakeWorld();
    const dyingBefore = mortal(before, { atCall: 1, moment: "before" });
    expect(await outcomeOf(dyingBefore.ports.start(runRequest({ path: "/w" })))).toBe("never returned");
    expect(before.requests).toHaveLength(0);

    const after = new FakeWorld();
    const dyingAfter = mortal(after, { atCall: 1, moment: "after" });
    expect(await outcomeOf(dyingAfter.ports.start(runRequest({ path: "/w" })))).toBe("never returned");
    expect(after.requests).toHaveLength(1);
  });

  it("calls nothing more once it is dead: not what it was counting, and not anything else", async () => {
    const world = new FakeWorld();
    const dying = mortal(world, { atCall: 1, moment: "before" });
    void dying.ports.seal(TEST_PROJECT, stream, label);
    await dying.died;

    expect(await outcomeOf(dying.ports.prepare(TEST_PROJECT, stream))).toBe("never returned");
    expect(await outcomeOf(dying.ports.start(runRequest({ path: "/w" })))).toBe("never returned");
    expect(await outcomeOf(dying.ports.integrate(TEST_PROJECT, stream, world.trunk))).toBe("never returned");
    expect(world.opened).toEqual([]);
    expect(world.requests).toEqual([]);
  });

  it("may die at the making of a map, which counts as a call though it changes nothing", async () => {
    const asked = { project: TEST_PROJECT, workspace: { stream, path: "/w" }, maxChars: 100 };
    const before = new FakeWorld();
    const dyingBefore = mortal(before, { atCall: 1, moment: "before" });
    expect(await outcomeOf(dyingBefore.ports.describe(asked))).toBe("never returned");
    expect(before.maps).toEqual([]);

    const after = new FakeWorld();
    const dyingAfter = mortal(after, { atCall: 1, moment: "after" });
    expect(await outcomeOf(dyingAfter.ports.describe(asked))).toBe("never returned");
    expect(after.maps).toEqual([asked]);

    const later = new FakeWorld();
    const dyingLater = mortal(later, { atCall: 2, moment: "before" });
    expect(await outcomeOf(dyingLater.ports.describe(asked))).toBe("returned");
    expect(await outcomeOf(dyingLater.ports.start(runRequest({ path: "/w" })))).toBe("never returned");
  });

  it("goes on as usual until the call it dies at", async () => {
    const world = new FakeWorld();
    const dying = mortal(world, { atCall: 2, moment: "before" });
    expect(await outcomeOf(dying.ports.prepare(TEST_PROJECT, stream))).toBe("returned");
    expect(await outcomeOf(dying.ports.start(runRequest({ path: "/w" })))).toBe("returned");
    expect(await outcomeOf(dying.ports.seal(TEST_PROJECT, stream, label))).toBe("never returned");
  });
});
