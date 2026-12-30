import { type CommitId, CommitIdSchema, InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { InstallationRecord } from "../../installation/installation.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { BOROS } from "../../testing/stopped-queues.ts";
import { listWhatWaitsForOwner } from "../waiting-for-owner.ts";

const at = (ms: number) => InstantSchema.parse(ms);
const commit = (digit: string): CommitId => CommitIdSchema.parse(digit.repeat(40));

describe("a version of boros that was refused", () => {
  const [RAN, TRIED, LATER] = [commit("a"), commit("b"), commit("c")];
  const refusal = (
    tried: CommitId,
    ms: number,
    stage: "doctor" | "putBack" = "doctor",
  ): InstallationRecord => ({
    kind: "updateRefused",
    running: RAN,
    tried,
    stage,
    said: "git is missing",
    at: at(ms),
  });
  const startOf = (started: CommitId, ms: number): InstallationRecord => ({
    kind: "started",
    version: "0.6.0",
    commit: started,
    at: at(ms),
  });
  const moved: InstallationRecord = { kind: "runtimeMoved", left: RAN, taken: LATER, at: at(8) };

  async function waitingAfter(records: readonly InstallationRecord[], project = BOROS) {
    const app = testApplication({});
    await app.store.transaction(async (tx) => {
      for (const record of records) await tx.recordInstallation(record);
    });
    return app.store.transaction((tx) =>
      listWhatWaitsForOwner(tx, project, { streams: [], policy: TEST_POLICY }),
    );
  }
  const waitOf = (tried: CommitId, since: number) => ({
    kind: "update_refused",
    key: tried,
    since,
    commit: tried,
  });

  it("waits in the project that says selfUpdate and in no other, by the commit that was tried", async () => {
    const records = [startOf(LATER, 1), refusal(TRIED, 5)];
    expect(await waitingAfter(records)).toEqual([waitOf(TRIED, 5)]);
    expect(await waitingAfter(records, TEST_PROJECT)).toEqual([]);
  });

  it("waits until a start on another commit is recorded, and not only until the runtime moved", async () => {
    const records = [refusal(TRIED, 5), startOf(RAN, 6), moved];
    expect(await waitingAfter(records)).toEqual([waitOf(TRIED, 5)]);
    expect(await waitingAfter([...records, startOf(LATER, 9)])).toEqual([]);
  });

  it("waits only as the newest refusal, and as none when its owner put the one before back since", async () => {
    expect(await waitingAfter([refusal(TRIED, 5), refusal(LATER, 6)])).toEqual([waitOf(LATER, 6)]);
    expect(await waitingAfter([refusal(TRIED, 5), refusal(LATER, 6, "putBack")])).toEqual([]);
  });
});
