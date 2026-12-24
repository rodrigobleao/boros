import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodeJob } from "@boros/jobs";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { ProcessRuntime } from "./process-runtime.ts";

const root = mkdtempSync(join(tmpdir(), "boros-runs-removed-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const removed = StreamIdSchema.parse("removed");
const other = StreamIdSchema.parse("other");

let cases = 0;

/** A folder of runs where two streams left a run each, with what a sandbox left in it. */
function world() {
  const at = join(root, `case-${++cases}`);
  const runtime = new ProcessRuntime(join(at, "runs"), (dir) => nodeJob("unused.ts", [dir]));
  for (const stream of [removed, other]) {
    const run = runtime.folderOf({ stream, id: EffectIdSchema.parse("run-1") });
    mkdirSync(join(run, "tmp"), { recursive: true });
    writeFileSync(join(run, "tmp", "scratch"), "left by the run");
  }
  return { at, runtime };
}

describe("removing the runs of a stream", () => {
  it("removes the folder of every run of the stream, by way of the place aside, and no other", () => {
    const { at, runtime } = world();
    const aside = join(at, "removing", removed, "runs");

    runtime.removeStream(removed, aside);
    expect(existsSync(join(at, "runs", removed))).toBe(false);
    expect(existsSync(aside)).toBe(false);
    expect(existsSync(join(at, "runs", other, "run-1", "tmp", "scratch"))).toBe(true);
  });

  it("refuses a name that is no stream, as the one that would name all the streams, and touches nothing", () => {
    const { at, runtime } = world();

    expect(() => Reflect.apply(runtime.removeStream, runtime, [".", join(at, "aside")])).toThrow();
    expect(existsSync(join(at, "runs", other))).toBe(true);
  });
});
