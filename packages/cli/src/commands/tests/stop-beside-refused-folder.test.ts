import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EffectRef, runUntilIdle, workUntilTold } from "@boros/application";
import {
  type FakeEnding,
  oneStep,
  plan,
  RecordedTroubles,
  stream,
  tell,
  testApplication,
  until,
} from "@boros/application/testing";
import { EffectIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adaptersOverFolder } from "../../testing/adapters-over-folder.ts";
import { underWayOf } from "../compose.ts";

let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "boros-stop-beside-refused-"));
  vi.stubEnv("TMPDIR", folder);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

function roundNamed(id: string): EffectRef {
  return { stream, id: EffectIdSchema.parse(id) };
}

function linkInPlaceOfTemporaryFolder(folderOfGate: string): string {
  mkdirSync(folderOfGate, { recursive: true });
  const digest = createHash("sha256").update(folderOfGate).digest("hex").slice(0, 16);
  const link = join(folder, `boros-${digest}`);
  symlinkSync(folder, link);
  return link;
}

function troubleOfLink(round: string, link: string) {
  return {
    about: `the temporary folders of the round ${round} of the stream stream-1`,
    wrong: [
      `The temporary folder of a gate that ended was not removed: ${link} is the place of the temporary folder of a gate, and what is there is a link. boros left it as it is: see whose it is and take it away.`,
    ],
  };
}

describe("a link in place of the temporary folder of a gate whose round is stopped", () => {
  it("fails no start of boros: every stray is stopped, the link is told, and the work begins", async () => {
    const troubles = new RecordedTroubles();
    const { runtime, gates } = adaptersOverFolder(folder, { troubles });
    const strays = ["round-1", "round-2", "round-3"].map(roundNamed);
    const link = linkInPlaceOfTemporaryFolder(join(gates.folderOf(roundNamed("round-1")), "1-tests"));
    const list = async () => strays.map((ref) => ({ kind: "gates", ref }) as const);
    const app = { ...testApplication({ troubles }), underWay: { ...underWayOf(runtime, gates), list } };
    const before = vi.fn();

    await workUntilTold(app, { before, wait: () => false });

    expect(before).toHaveBeenCalledOnce();
    expect(strays.filter((ref) => !existsSync(join(gates.folderOf(ref), "stopped")))).toEqual([]);
    expect(readlinkSync(link)).toBe(folder);
    expect(troubles.told.filter(({ wrong }) => wrong.length > 0)).toEqual([troubleOfLink("round-1", link)]);
  });

  it("fails no order to stop a stream: it is answered, and the run after the round is stopped too", async () => {
    const troubles = new RecordedTroubles();
    const { runtime, gates } = adaptersOverFolder(folder, { troubles });
    const app = { ...testApplication({ troubles }), underWay: underWayOf(runtime, gates) };
    app.world.onRun = () => new Promise<FakeEnding>(() => {});
    await plan(app, stream, oneStep);
    void runUntilIdle(app);
    await until(() => app.world.requests.length === 1);
    const run = roundNamed(app.world.requests[0]?.run.id ?? "");
    const setup = roundNamed(`${run.id}-setup`);
    const link = linkInPlaceOfTemporaryFolder(join(gates.folderOf(setup), "1-install"));

    expect(await tell(app, stream, { type: "CancelStream" })).toMatchObject({ kind: "accepted" });

    expect(existsSync(join(runtime.folderOfRun(run), "stopped"))).toBe(true);
    expect(troubles.told).toEqual([troubleOfLink(setup.id, link)]);
  });
});
