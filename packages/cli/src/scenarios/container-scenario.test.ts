import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { containerNameOf, containersWork } from "@boros/container-docker";
import { TEST_IMAGE } from "@boros/container-docker/testing";
import { StreamIdSchema } from "@boros/kernel";
import { commitAt, fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, submit, tell, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { EVIDENCE_FOLDER } from "../constants.ts";
import {
  installTestProject,
  requestOf,
  TEST_POLICY_FILE,
  type TestInstallation,
  withoutReplan,
} from "../testing/installation.ts";

/** These tests run real git, a real database and real containers. Each one takes a few seconds. */
const TIMEOUT_MS = 60_000;

/** The gate of the project, as a shell says it: no text file may say BROKEN. It also proves where it ran. */
const CHECK = 'test "$(pwd)" = /tmp/boros/work && ! grep -q BROKEN ./*.txt';

let installed: TestInstallation;
let project: ProjectConfig;
beforeEach(async () => {
  installed = await installTestProject();
  project = contained([{ name: "check", command: ["sh", "-c", CHECK] }]);
});
afterEach(() => installed.remove());

/** The project of the tests, with its gates run in a container. */
function contained(gates: unknown[], image = TEST_IMAGE): ProjectConfig {
  return ProjectConfigSchema.parse({ ...installed.project, gates, container: { image } });
}

/**
 * Delivers a request, and answers the overview and the kinds of the events of its stream. Nothing
 * is planned again here: a stream that its gate refuses is parked for that refusal.
 */
async function deliver(request: ReturnType<typeof requestOf>, of = project) {
  const app = compose({ ...withoutReplan(installed), project: of });
  try {
    const { stream } = await submit(app, of, request);
    await work(app, installed.dataDir);
    const events = (await app.store.transaction((tx) => tx.eventsOf(stream))).map((event) => event.body);
    return { lines: await overview(app), events, types: events.map((event) => event.type) };
  } finally {
    await app.store.close();
  }
}

/**
 * The folders of the gates that ran for a stream, the oldest round first. A container is named
 * after the folder of its gate as boros names it: a boros that is started as a command names its
 * data folder by its real path, which on some systems is not the one the test was given.
 */
function gateFoldersOf(stream: string, dataDir = installed.dataDir): string[] {
  const rounds = join(dataDir, EVIDENCE_FOLDER, stream);
  if (!existsSync(rounds)) return [];
  return readdirSync(rounds).flatMap((round) =>
    readdirSync(join(rounds, round)).map((gate) => join(rounds, round, gate)),
  );
}

function isThere(dir: string): boolean {
  const args = ["ps", "--all", "--quiet", "--filter", `name=^${containerNameOf(dir)}$`];
  return execFileSync("docker", args, { encoding: "utf8" }).trim() !== "";
}

async function until(holds: () => boolean): Promise<boolean> {
  for (let tries = 0; tries < 400 && !holds(); tries++) await sleep(50);
  return holds();
}

/** These tests need Docker and their image. Where either is missing, they have nothing to prove. */
const available = await containersWork(TEST_IMAGE);

describe.skipIf(!available)(
  "a project whose gates run in a container, with real git and a real Docker",
  () => {
    it(
      "delivers a request: the gate ran in the container, on the files that were then committed",
      async () => {
        const { lines, types } = await deliver(
          requestOf("books", { title: "Add the model", path: "model.txt", content: "a book\n" }),
        );

        expect(types).toEqual([
          "StreamPlanned",
          "RunStarted",
          "RunSucceeded",
          "GatesPassed",
          "StepSealed",
          "ChangeAssessed",
          "StreamMerged",
        ]);
        expect(lines).toEqual([expect.stringMatching(/^books {2}merged at [0-9a-f]{10} /)]);
        expect(await fileAt(installed.project.repository, "main", "model.txt")).toBe("a book");
        const [gate] = gateFoldersOf("books");
        expect(JSON.parse(readFileSync(join(gate ?? "", "container.json"), "utf8"))).toMatchObject({
          image: TEST_IMAGE,
          command: ["sh", "-c", CHECK],
        });
        expect(isThere(gate ?? "")).toBe(false);
      },
      TIMEOUT_MS,
    );

    it(
      "keeps out of the trunk what its gate refuses in the container, and says what the gate printed",
      async () => {
        const trunkBefore = await commitAt(installed.project.repository, "main");
        const loud = contained([
          { name: "check", command: ["sh", "-c", `${CHECK} || { echo model.txt says BROKEN; exit 1; }`] },
        ]);
        const { lines, events } = await deliver(
          requestOf("broken", { title: "Break it", path: "model.txt", content: "BROKEN\n" }),
          loud,
        );

        expect(lines).toEqual([
          expect.stringMatching(
            /^broken {2}parked: attempts_exhausted\. The scripted analyst stops a work whose step used every try\. It reported: model\.txt says BROKEN exit code 1 /,
          ),
        ]);
        expect(events.find((event) => event.type === "GatesFailed")).toMatchObject({
          gate: "check",
          detail: "model.txt says BROKEN\nexit code 1",
        });
        expect(await commitAt(installed.project.repository, "main")).toBe(trunkBefore);
      },
      TIMEOUT_MS,
    );

    it(
      "checks what would be committed and nothing else: a file that the project ignores is not there",
      async () => {
        // The run leaves a file that git ignores and that says BROKEN. In the workspace the gate would see it.
        const sees = contained([{ name: "check", command: ["sh", "-c", `${CHECK}; ls`] }]);
        const request = requestOf(
          "ignored",
          { title: "Ignore the notes", path: ".gitignore", content: "notes.txt\n" },
          { title: "Leave a note", path: "notes.txt", content: "BROKEN\n" },
        );
        const { lines } = await deliver(request, sees);
        expect(lines).toEqual([expect.stringMatching(/^ignored {2}merged at /)]);
      },
      TIMEOUT_MS,
    );

    it(
      "is parked, and not told that its work failed, when the image is not on the machine",
      async () => {
        const missing = contained([{ name: "check", command: ["true"] }], "boros-test/no-such-image:0.0.0");
        const { lines, types } = await deliver(
          requestOf("early", { title: "Add a note", path: "note.txt", content: "x\n" }),
          missing,
        );

        expect(types.filter((type) => type === "RunStarted")).toHaveLength(1);
        expect(lines).toEqual([
          expect.stringMatching(
            /^early {2}parked: effect_failed\. The image boros-test\/no-such-image:0\.0\.0 is not on this machine\. boros pulls no image/,
          ),
        ]);
      },
      TIMEOUT_MS,
    );

    it(
      "has the container of its gate ended when the stream is cancelled, and nothing of it is left",
      async () => {
        const endless = contained([{ name: "endless", command: ["sleep", "600"] }]);
        const app = compose({ ...installed, project: endless });
        const other = compose({ ...installed, project: endless });
        try {
          await submit(
            app,
            endless,
            requestOf("stopped", { title: "Add a note", path: "note.txt", content: "x\n" }),
          );
          const working = work(app, installed.dataDir);
          expect(await until(() => gateFoldersOf("stopped").some(isThere))).toBe(true);
          const [gate] = gateFoldersOf("stopped");

          const cancelled = await tell(other, endless, StreamIdSchema.parse("stopped"), {
            type: "CancelStream",
          });
          expect(cancelled.kind).toBe("accepted");
          await working;

          expect(await overview(app)).toEqual([expect.stringMatching(/^stopped {2}parked: cancelled\./)]);
          expect(await until(() => !isThere(gate ?? ""))).toBe(true);
        } finally {
          await app.store.close();
          await other.store.close();
        }
      },
      TIMEOUT_MS,
    );
  },
);

describe.skipIf(!available)("a boros that is killed while a gate runs in its container", () => {
  const BOROS = join(import.meta.dirname, "..", "..", "bin", "boros.mjs");
  const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];
  const withProject = ["--project", "project.json", "--data", "data", "--policy", "policy.yaml"];
  const boros = (...args: string[]) =>
    spawnSync(process.execPath, [...NODE_FLAGS, BOROS, ...args], { cwd: installed.folder, encoding: "utf8" });

  it(
    "leaves the container going, and the next boros waits for that same gate: it is not run twice",
    async () => {
      // A gate that takes a while, and leaves a line each time it runs.
      const slow = contained([
        { name: "check", command: ["sh", "-c", `echo the gate ran; sleep 4; ${CHECK}`] },
      ]);
      writeFileSync(
        join(installed.folder, "project.json"),
        JSON.stringify({ ...slow, repository: "project.git" }),
      );
      writeFileSync(join(installed.folder, "policy.yaml"), TEST_POLICY_FILE);
      const request = requestOf("survives", { title: "Add a note", path: "note.txt", content: "x\n" });
      writeFileSync(join(installed.folder, "request.json"), JSON.stringify(request));
      expect(boros("submit", "request.json", ...withProject).stdout).toBe("survives  accepted\n");

      const doomed = spawn(process.execPath, [...NODE_FLAGS, BOROS, "run", ...withProject], {
        cwd: installed.folder,
        stdio: "ignore",
      });
      const gone = once(doomed, "exit");
      const gates = () => gateFoldersOf("survives", join(realpathSync(installed.folder), "data"));
      expect(await until(() => gates().some(isThere))).toBe(true);
      doomed.kill("SIGKILL");
      await gone;
      const [gate] = gates();
      expect(isThere(gate ?? "")).toBe(true);

      const survivor = boros("run", ...withProject);

      expect(survivor.stderr).toBe("");
      expect(survivor.stdout).toMatch(/^survives {2}merged at [0-9a-f]{10} /);
      expect(gates()).toEqual([gate]);
      expect(readFileSync(join(gate ?? "", "output.log"), "utf8").match(/the gate ran/g)).toHaveLength(1);
      expect(await until(() => !isThere(gate ?? ""))).toBe(true);
    },
    TIMEOUT_MS,
  );
});
