import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { handClock } from "@boros/application/testing";
import type { CommitId } from "@boros/kernel";
import { LOCK_FILE } from "../constants.ts";
import type { InstallationNamed } from "../installation/installation-flags.ts";
import type { Holder } from "../installation/instance-lock.ts";
import {
  type EndOfGoingBack,
  type GoingBack,
  goBackToPreviousVersion,
  putRuntimeBack,
} from "../updates/put-back.ts";
import type { RuntimeOfBoros } from "../updates/self-updates.ts";
import { readEverythingIn } from "./everything-in.ts";
import type { UpdateBench } from "./update-bench.ts";

export type PutBackBench = {
  readonly given: InstallationNamed;
  readonly previous: string;
  readonly discarded: string;
  readonly said: string[];
  moveRuntime(content: string, running?: CommitId): Promise<CommitId>;
  putBack(limits?: Partial<RuntimeOfBoros["timeoutsMs"]>): Promise<number>;
  goBack(refusal: GoingBack["refusal"]): Promise<EndOfGoingBack>;
  bothVersions(): object;
  writeLockOf(holder: Holder): void;
};

export function preparePutBackIn(bench: UpdateBench): PutBackBench {
  const { root, runtime, store } = bench;
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  const given = {
    dataDir,
    projectFiles: [join(root, "shop.json")],
    policyFile: join(root, "policy.yaml"),
    listen: "127.0.0.1:8787",
  };
  const previous = `${runtime.folder}.previous`;
  const app = { store, clock: handClock() };
  const said: string[] = [];
  const say = (line: string) => {
    said.push(line);
  };
  return {
    given,
    previous,
    discarded: `${runtime.folder}.discarded`,
    said,
    moveRuntime: async (content, running = bench.running) => {
      const taken = await bench.commitToTrunk(content);
      const updates = bench.updates({ running });
      await updates.lookAtFollowedTrunk(new AbortController().signal);
      await updates.takeReadyCopy();
      if (existsSync(bench.copy)) throw new Error("The copy was not taken.");
      return taken;
    },
    putBack: (limits = {}) => {
      const timeoutsMs = { ...runtime.timeoutsMs, ...limits };
      return putRuntimeBack(app, given, say, { ...runtime, timeoutsMs });
    },
    goBack: (refusal) => goBackToPreviousVersion(app, { given, runtime, refusal }, say),
    bothVersions: () => ({ runtime: readEverythingIn(runtime.folder), previous: readEverythingIn(previous) }),
    writeLockOf: (holder) => writeFileSync(join(dataDir, LOCK_FILE), JSON.stringify(holder)),
  };
}
