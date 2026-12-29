import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProjectConfigSchema } from "@boros/application";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, submit, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { EXIT_OK, LOCK_FILE } from "../constants.ts";
import { waitOnTheClockUntil } from "../testing/clock-wait.ts";
import { writeGateHeldUntilLetGo } from "../testing/held-gate.ts";
import {
  installTestProject,
  requestOf,
  TEST_POLICY_FILE,
  type TestInstallation,
} from "../testing/installation.ts";

const BOROS = fileURLToPath(new URL("../main.ts", import.meta.url));
const TIMEOUT_MS = 60_000;

let installed: TestInstallation;
let starts: string;
let letGo: string;
beforeEach(async () => {
  const made = await installTestProject();
  const held = writeGateHeldUntilLetGo(made.folder);
  starts = held.starts;
  letGo = held.letGo;
  const { gates } = held;
  installed = { ...made, project: ProjectConfigSchema.parse({ ...made.project, gates }) };
  writeFileSync(join(installed.folder, "project.json"), JSON.stringify(installed.project));
  writeFileSync(join(installed.folder, "policy.yaml"), TEST_POLICY_FILE);
});
afterEach(() => {
  rmSync(starts, { force: true });
  installed.remove();
});

async function withComposedBoros<Value>(act: (app: ReturnType<typeof compose>) => Promise<Value>) {
  const app = compose(installed);
  try {
    return await act(app);
  } finally {
    await app.store.close();
  }
}

describe("a boros at work", () => {
  it(
    "ends when it is told to stop while a gate goes on, and the next one finishes with that gate",
    async () => {
      const books = requestOf("books", {
        title: "Add the book model",
        path: "model.txt",
        content: "a book\n",
      });
      await withComposedBoros((app) => submit(app, installed.project, books));
      const flags = ["--project", "project.json", "--data", installed.dataDir, "--policy", "policy.yaml"];
      const child = spawn(
        process.execPath,
        ["--disable-warning=ExperimentalWarning", BOROS, "run", ...flags],
        { cwd: installed.folder, stdio: ["ignore", "ignore", "pipe"] },
      );
      let errors = "";
      child.stderr.on("data", (chunk) => {
        errors += chunk;
      });
      const closed = once(child, "close");
      await waitOnTheClockUntil(() => existsSync(starts));

      child.kill("SIGTERM");
      expect(await closed).toEqual([EXIT_OK, null]);
      expect(errors).toBe("");
      expect(existsSync(letGo)).toBe(false);
      expect(existsSync(join(installed.dataDir, LOCK_FILE))).toBe(false);

      writeFileSync(letGo, "");
      const lines = await withComposedBoros(async (app) => {
        await work(app, installed.dataDir);
        return overview(app);
      });
      expect(lines).toEqual([expect.stringMatching(/^books {2}merged at .* {2}\(1 session, /)]);
      expect(readFileSync(starts, "utf8")).toMatch(/^\d+\n$/);
    },
    TIMEOUT_MS,
  );
});
