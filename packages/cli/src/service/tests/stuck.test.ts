import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT_FAILED } from "../../constants.ts";

const STUCK = fileURLToPath(new URL("../../testing/stuck-serving.ts", import.meta.url));
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-stuck-"));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

describe("a boros that serves and whose work is stuck", () => {
  // Only a process that never ends would show the fault here, and the time limit of the test ends that one.
  it("ends by itself, failed, and says which pass was under way and since when", async () => {
    const child = spawn(process.execPath, [...NODE_FLAGS, STUCK, dataDir], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let said = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      said += chunk;
    });

    // Closed once the process ended and its error output was read to the end.
    const [code] = await once(child, "close");

    expect(code).toBe(EXIT_FAILED);
    // The hand clock of the program starts at one second, and moves only once the work is stuck.
    expect(said).toMatch(
      /^boros: pass 1 has been under way since 1970-01-01T00:00:01\.000Z, for \d+ minutes, past longestPassMinutes of the policy \(1\); .*ending so that the service starts boros again\n$/m,
    );
  });
});
