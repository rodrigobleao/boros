import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { CommandGates } from "./command-gates.ts";

const root = mkdtempSync(join(tmpdir(), "boros-evidence-removed-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const removed = StreamIdSchema.parse("removed");
const other = StreamIdSchema.parse("other");

let cases = 0;

/** A folder of evidence where two streams left a round each: its stop mark, and a gate with what a sandbox left. */
function world() {
  const at = join(root, `case-${++cases}`);
  const gates = new CommandGates(join(at, "evidence"));
  for (const stream of [removed, other]) {
    const round = gates.folderOf({ stream, id: EffectIdSchema.parse("round-1") });
    mkdirSync(join(round, "1-lint", "tmp"), { recursive: true });
    writeFileSync(join(round, "stopped"), "");
    writeFileSync(join(round, "1-lint", "tmp", "scratch"), "left by the gate");
  }
  return { at, gates };
}

describe("removing the evidence of a stream", () => {
  it("removes the folder of every round of the stream, by way of the place aside, and no other", () => {
    const { at, gates } = world();
    const aside = join(at, "removing", removed, "evidence");

    gates.removeStream(removed, aside);
    expect(existsSync(join(at, "evidence", removed))).toBe(false);
    expect(existsSync(aside)).toBe(false);
    expect(existsSync(join(at, "evidence", other, "round-1", "1-lint", "tmp", "scratch"))).toBe(true);
  });

  it("refuses a name that is no stream, as the one that would name all the streams, and touches nothing", () => {
    const { at, gates } = world();

    expect(() => Reflect.apply(gates.removeStream, gates, [".", join(at, "aside")])).toThrow();
    expect(existsSync(join(at, "evidence", other))).toBe(true);
  });
});
