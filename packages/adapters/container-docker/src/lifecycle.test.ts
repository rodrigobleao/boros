import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { reapJob, stopJob } from "@boros/jobs";
import { afterAll, describe, expect, it } from "vitest";
import { containerNameOf, containersWork } from "./container.ts";
import { harness, isThere, until } from "./testing/harness.ts";
import { TEST_IMAGE } from "./testing/image.ts";

/** These tests run real containers. Each one takes about a second. */
const TIMEOUT_MS = 30_000;

const { tree, nextFolder, started, inContainer, remove } = harness();
afterAll(remove);

/** These tests need Docker and their image. Where either is missing, they have nothing to prove. */
const available = await containersWork(TEST_IMAGE);

describe.skipIf(!available)("the container of a gate", () => {
  it(
    "is ended at the time limit of the gate, and nothing of it is left",
    async () => {
      const { result, dir } = await inContainer("sleep 300", { timeoutMs: 1_500 });
      expect(result).toEqual({ exitCode: null, timedOut: true });
      expect(await until(() => !isThere(dir))).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "ends when its job is told to stop, and does not start again",
    async () => {
      const { dir, ended } = started("sleep 300");
      expect(await until(() => isThere(dir))).toBe(true);

      await stopJob(dir);

      expect(await ended).toBeUndefined();
      expect(await until(() => !isThere(dir))).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "ends when everything of its job is killed at once, with nobody left to end it",
    async () => {
      const { dir, ended } = started("sleep 300");
      expect(await until(() => isThere(dir))).toBe(true);

      await reapJob(dir);

      expect(await ended).toBeUndefined();
      expect(await until(() => !isThere(dir))).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "leaves in the folder of its job what was run, as evidence",
    async () => {
      const { dir, result } = await inContainer("true", { prepare: [["true"]], memoryMb: 256, cpus: 1 });
      expect(result).toEqual({ exitCode: 0, timedOut: false });
      expect(JSON.parse(readFileSync(join(dir, "container.json"), "utf8"))).toMatchObject({
        image: TEST_IMAGE,
        tree,
        prepare: [["true"]],
        command: ["sh", "-c", "true"],
        memoryMb: 256,
        cpus: 1,
      });
    },
    TIMEOUT_MS,
  );
});

describe.skipIf(!available)("a container that an earlier try left behind", () => {
  it(
    "is removed before the job starts its own: a job never has two",
    async () => {
      const dir = nextFolder();
      // It removes itself when its time is over, so a test that fails here leaves nothing for good.
      const leftover = [
        "run",
        "--detach",
        "--rm",
        "--pull",
        "never",
        "--name",
        containerNameOf(dir),
        TEST_IMAGE,
        "sleep",
        "300",
      ];
      execFileSync("docker", leftover, { stdio: "ignore" });
      expect(isThere(dir)).toBe(true);

      const again = await inContainer("echo the new one ran");

      expect(again.dir).toBe(dir);
      expect(again.result).toEqual({ exitCode: 0, timedOut: false });
      expect(again.output).toContain("the new one ran");
      expect(isThere(dir)).toBe(false);
    },
    TIMEOUT_MS,
  );
});
