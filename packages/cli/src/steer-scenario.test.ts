import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Work } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { commitAt, fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tell } from "./commands.ts";
import { compose } from "./compose.ts";
import { loadAccess, serve } from "./serve.ts";
import {
  installTestProject,
  requestOf,
  TEST_POLICY_FILE,
  type TestInstallation,
} from "./testing/installation.ts";

/** These tests run the real command, real git and real processes. Each one may take several seconds. */
const TIMEOUT_MS = 60_000;
const BOROS = join(import.meta.dirname, "..", "bin", "boros.mjs");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];

/**
 * Long enough for the order to stop to find the run still under way, on a machine that is busy with
 * other tests. The tests do not wait this long for the run that is stopped.
 */
const LONG_PAUSE_MS = 8_000;

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
  writeFileSync(
    join(installed.folder, "project.json"),
    JSON.stringify({ ...installed.project, repository: "project.git" }),
  );
  writeFileSync(join(installed.folder, "policy.yaml"), TEST_POLICY_FILE);
});
afterEach(() => installed.remove());

const withProject = ["--project", "project.json", "--data", "data", "--policy", "policy.yaml"];

function boros(...args: string[]) {
  return spawnSync(process.execPath, [...NODE_FLAGS, BOROS, ...args], {
    cwd: installed.folder,
    encoding: "utf8",
  });
}

function startBoros(...args: string[]): ChildProcess {
  return spawn(process.execPath, [...NODE_FLAGS, BOROS, ...args], { cwd: installed.folder, stdio: "ignore" });
}

function submit(name: string, request: ReturnType<typeof requestOf>): void {
  writeFileSync(join(installed.folder, `${name}.json`), JSON.stringify(request));
  expect(boros("submit", `${name}.json`, ...withProject).stdout).toBe(`${name}  accepted\n`);
}

/** Whether a folder, or any folder under it, holds the record that a job writes once it is running. */
function holdsAJob(folder: string): boolean {
  if (!existsSync(folder)) return false;
  return readdirSync(folder, { withFileTypes: true }).some((entry) =>
    entry.isDirectory() ? holdsAJob(join(folder, entry.name)) : entry.name === "job.json",
  );
}

async function untilARunIsUnderWay(): Promise<void> {
  const runs = join(installed.folder, "data", "runs");
  for (let tries = 0; tries < 600 && !holdsAJob(runs); tries++) await sleep(50);
  if (!holdsAJob(runs)) throw new Error("boros never started the run.");
}

describe("the cancel command, while another boros works", () => {
  it(
    "ends the run under way of that stream, parks it, and lets the boros that works finish by itself",
    async () => {
      submit(
        "slow",
        requestOf("slow", {
          title: "Take a while",
          path: "slow.txt",
          content: "done\n",
          waitMs: LONG_PAUSE_MS,
        }),
      );
      const working = startBoros("run", ...withProject);
      const finished = once(working, "exit");
      await untilARunIsUnderWay();

      const cancelled = boros("cancel", "slow", "--why", "The feature was dropped.", ...withProject);
      expect(cancelled.stderr).toBe("");
      expect(cancelled.stdout).toBe("slow  accepted\n");
      const [exitCode] = await finished;

      expect(exitCode).toBe(0);
      // The run was told to stop and said its last word, which is on record as a session of the stream.
      expect(boros("status", ...withProject).stdout).toMatch(
        /^0 under way, 0 merged in the last 24 hours\nslow {2}parked: cancelled\. The feature was dropped\. {2}\(1 session, /,
      );
      // Nothing of the stream is left running, and nothing of it reached its workspace or the trunk.
      expect(boros("stop", ...withProject).stdout).toBe("stopped 0 under way\n");
      expect(existsSync(join(installed.folder, "data", "workspaces", "slow", "slow.txt"))).toBe(false);
      // A boros that works again starts nothing for it.
      expect(boros("run", ...withProject).stdout).toMatch(/^slow {2}parked: cancelled\./);
    },
    TIMEOUT_MS,
  );

  it(
    "ends the gates under way of that stream, as it ends a run",
    async () => {
      // A project whose one gate never ends by itself.
      const endless = [{ name: "endless", command: ["node", "-e", "setTimeout(() => {}, 600000)"] }];
      writeFileSync(
        join(installed.folder, "project.json"),
        JSON.stringify({ ...installed.project, repository: "project.git", gates: endless }),
      );
      submit("note", requestOf("note", { title: "Add a note", path: "note.txt", content: "a note\n" }));
      const working = startBoros("run", ...withProject);
      const finished = once(working, "exit");
      const evidence = join(installed.folder, "data", "evidence");
      for (let tries = 0; tries < 600 && !holdsAJob(evidence); tries++) await sleep(50);
      expect(holdsAJob(evidence)).toBe(true);

      expect(boros("cancel", "note", ...withProject).stdout).toBe("note  accepted\n");
      const [exitCode] = await finished;

      expect(exitCode).toBe(0);
      expect(boros("status", ...withProject).stdout).toMatch(
        /^0 under way, 0 merged in the last 24 hours\nnote {2}parked: cancelled\./,
      );
      expect(boros("stop", ...withProject).stdout).toBe("stopped 0 under way\n");
    },
    TIMEOUT_MS,
  );

  it(
    "is refused, and says why, for a stream that is already in the trunk",
    async () => {
      submit("quick", requestOf("quick", { title: "Add a note", path: "note.txt", content: "a note\n" }));
      expect(boros("run", ...withProject).stdout).toMatch(/^quick {2}merged at /);

      const refused = boros("cancel", "quick", ...withProject);
      expect(refused.status).toBe(1);
      expect(refused.stdout).toBe("quick  rejected: unexpected_command, the stream is merged\n");
      expect(boros("cancel", ...withProject).status).toBe(2);
    },
    TIMEOUT_MS,
  );
});

describe("a boros that died right after it recorded that a stream was cancelled", () => {
  it(
    "left the run of that stream going, and the next boros to work ends it before anything else",
    async () => {
      submit(
        "slow",
        requestOf("slow", {
          title: "Take a while",
          path: "slow.txt",
          content: "done\n",
          waitMs: LONG_PAUSE_MS,
        }),
      );
      const working = startBoros("run", ...withProject);
      const finished = once(working, "exit");
      await untilARunIsUnderWay();
      // The cancel is recorded and nothing is ended: what the process that died never got to do.
      const app = compose({ ...installed, settings: installed.settings });
      try {
        const mute = { ...app, underWay: { stop: async () => {}, list: async () => [] } };
        expect(
          await tell(mute, installed.project, StreamIdSchema.parse("slow"), { type: "CancelStream" }),
        ).toMatchObject({
          kind: "accepted",
        });
      } finally {
        await app.store.close();
      }
      working.kill("SIGKILL");
      await finished;

      // The stream was told to stop and the run went on. The next boros stops it, and takes its last word.
      expect(boros("status", ...withProject).stdout).toMatch(
        /^1 under way, 0 merged in the last 24 hours\nslow {2}stopping/,
      );
      expect(boros("run", ...withProject).stdout).toMatch(
        /^slow {2}parked: cancelled\. The stream was cancelled\. {2}\(1 session, /,
      );
      expect(boros("stop", ...withProject).stdout).toBe("stopped 0 under way\n");
    },
    TIMEOUT_MS,
  );
});

describe("a boros that serves the API", () => {
  it(
    "ends what no stream waits for before it listens, as the one that works does",
    async () => {
      const app = compose({ ...installed, settings: installed.settings });
      const stray = {
        kind: "run",
        ref: { stream: StreamIdSchema.parse("gone"), id: EffectIdSchema.parse("an-effect-of-before") },
      } as const;
      const stopped: Work[] = [];
      const underWay = {
        list: async () => [stray],
        stop: async (work: Work) => {
          stopped.push(work);
        },
      };
      const access = loadAccess(join(installed.dataDir, "access.yaml"));
      const serving = await serve({ ...app, underWay }, installed.dataDir, access, "127.0.0.1:0");
      try {
        expect(stopped).toEqual([stray]);
      } finally {
        await serving.close();
        await app.store.close();
      }
    },
    TIMEOUT_MS,
  );
});

describe("the resume command", () => {
  it(
    "takes a cancelled stream up again, and the next run delivers it",
    async () => {
      submit("note", requestOf("note", { title: "Add a note", path: "note.txt", content: "a note\n" }));
      expect(boros("cancel", "note", ...withProject).stdout).toBe("note  accepted\n");
      expect(boros("run", ...withProject).stdout).toMatch(
        /^note {2}parked: cancelled\. The stream was cancelled\./,
      );

      expect(boros("resume", "note", ...withProject).stdout).toBe("note  accepted\n");
      expect(boros("resume", "note", ...withProject).stdout).toBe(
        "note  rejected: unexpected_command, the stream is ready\n",
      );
      expect(boros("run", ...withProject).stdout).toMatch(/^note {2}merged at [0-9a-f]{10} {2}\(1 session, /);
      expect(await fileAt(installed.project.repository, "main", "note.txt")).toBe("a note");
    },
    TIMEOUT_MS,
  );
});

describe("the authorize command", () => {
  it(
    "lets into the trunk the change that the stream kept, and no other commit than the one that is named",
    async () => {
      const { repository } = installed.project;
      const trunkBefore = await commitAt(repository, "main");
      submit(
        "secret",
        requestOf("secret", {
          title: "Add the settings of production",
          path: ".env.production",
          content: "TOKEN=abc\n",
        }),
      );
      expect(boros("run", ...withProject).stdout).toMatch(/^secret {2}parked: needs_authorization\./);
      const kept = await commitAt(repository, "boros/secret");

      const wrong = boros("authorize", "secret", "--commit", "e".repeat(40), ...withProject);
      expect(wrong.status).toBe(1);
      expect(wrong.stdout).toBe("secret  rejected: another_commit, the stream is parked\n");
      expect(boros("resume", "secret", ...withProject).stdout).toBe(
        "secret  rejected: needs_authorization, the stream is parked\n",
      );
      expect(boros("run", ...withProject).stdout).toMatch(/^secret {2}parked: needs_authorization\./);
      expect(await commitAt(repository, "main")).toBe(trunkBefore);

      expect(boros("authorize", "secret", "--commit", kept, ...withProject).stdout).toBe(
        "secret  accepted\n",
      );
      expect(boros("run", ...withProject).stdout).toMatch(/^secret {2}merged at /);
      expect(await commitAt(repository, "main")).toBe(kept);
      expect(await fileAt(repository, "main", ".env.production")).toBe("TOKEN=abc");
    },
    TIMEOUT_MS,
  );
});
