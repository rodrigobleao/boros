import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Janitor } from "../janitor/janitor";
import { tempIn } from "../sessions/manager";
import { evalTempRoot } from "./temp";

function janitorFor(home: string): Janitor {
  const dirs = {
    home,
    worktrees: join(home, "worktrees"),
    stores: join(home, "stores"),
    sessionTemp: tempIn(home),
    transcripts: join(home, "transcripts"),
    logs: join(home, "logs"),
    agentTemp: [join(home, "agent-tmp")],
    sharedTemp: [join(home, "shared-tmp")],
  };
  for (const d of Object.values(dirs).flat()) mkdirSync(d, { recursive: true });
  return new Janitor({
    dirs,
    // The heart's own process: it knows none of the eval run's sessions.
    liveSessions: () => new Set(),
    runningCards: () => new Set(),
    cardStatus: () => null,
    removeWorktree: async () => {},
    pruneTranscripts: () => [],
    settings: () => ({ budgetGb: 10, logMaxMb: 1 }),
    notify: () => {},
    now: () => new Date(),
  });
}

describe("evalTempRoot", () => {
  it("keeps a running eval session's temp folder out of the heart janitor's sweep", async () => {
    const home = tempDir("eval-temp");
    const janitor = janitorFor(home);
    const run = evalTempRoot(home);
    const session = join(run.path, "eval-session");
    mkdirSync(session);
    writeFileSync(join(session, "work"), "x");
    await janitor.sweep();
    expect(existsSync(join(session, "work"))).toBe(true);
    expect(run.path.startsWith(`${tempIn(home)}/`)).toBe(false);
  });

  it("removes the run's temp root when the run ends", () => {
    const home = tempDir("eval-temp");
    const run = evalTempRoot(home);
    mkdirSync(join(run.path, "eval-session"));
    run.remove();
    expect(existsSync(run.path)).toBe(false);
  });

  it("gives each run its own root", () => {
    const home = tempDir("eval-temp");
    const a = evalTempRoot(home);
    const b = evalTempRoot(home);
    expect(a.path).not.toBe(b.path);
  });
});
